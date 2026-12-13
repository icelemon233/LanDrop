const { spawn } = require('node:child_process');
const { randomBytes, randomUUID } = require('node:crypto');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');

function workerCommand(root, packaged, resourcesPath = process.resourcesPath) {
  if (packaged) return { executable: path.join(resourcesPath, 'service', 'LanDrop.Service.exe'), args: [] };
  const local = path.join(root, '.venv', 'Scripts', 'python.exe');
  return { executable: process.env.LANDROP_PYTHON || (fs.existsSync(local) ? local : 'python'), args: [path.join(root, 'service.py')] };
}

class ServiceClient extends EventEmitter {
  constructor({ root, dataDirectory, packaged = false, resourcesPath, port = 41421, testData = false, loopback = false, approveUpgrade = false }) {
    super();
    this.secret = randomBytes(32).toString('base64url');
    this.pending = new Map();
    this.ready = null;
    this.closed = false;
    this.lastError = '';
    const command = workerCommand(root, packaged, resourcesPath);
    const args = [...command.args, '--state-dir', dataDirectory, '--port', String(port)];
    if (testData) args.push('--test-data');
    if (loopback) args.push('--qa-loopback');
    if (approveUpgrade) args.push('--approve-upgrade');
    this.child = spawn(command.executable, args, {
      cwd: packaged ? (resourcesPath || process.resourcesPath) : root,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, PYTHONUTF8: '1', PYTHONUNBUFFERED: '1' },
    });
    this.exit = new Promise((resolve) => this.child.once('close', (code) => {
      this.closed = true;
      for (const request of this.pending.values()) {
        clearTimeout(request.timer);
        request.reject(new Error('文件传输后台已停止。'));
      }
      this.pending.clear();
      this.emit('closed', code);
      resolve(code);
    }));
    this.child.stderr.on('data', () => { this.lastError = '后台启动或运行失败，详细信息保存在应用错误日志中。'; });
    this.child.on('error', (error) => this.emit('startup-error', error));
    this.child.stdin.on('error', (error) => {
      this.pipeError = error;
      for (const request of this.pending.values()) {
        clearTimeout(request.timer);
        request.reject(new Error('后台连接已中断，请检查传输结果。'));
      }
      this.pending.clear();
      if (!this.ready) this.emit('startup-error', error);
      else if (!this.closed) this.emit('protocol-error', new Error('文件传输后台已断开。'));
    });
    this.lines = readline.createInterface({ input: this.child.stdout, crlfDelay: Infinity });
    this.lines.on('line', (line) => this.receive(line));
  }

  send(message) {
    if (this.closed || this.pipeError || !this.child.stdin.writable) throw new Error('文件传输后台已断开。');
    const payload = JSON.stringify({ ...message, token: this.secret });
    if (Buffer.byteLength(payload) > 65536) throw new Error('后台命令超过协议限制。');
    this.child.stdin.write(payload + '\n');
  }

  start() {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(new Error('文件传输后台启动超时。')), 45000);
      const started = (value) => {
        void fetch(this.base + '/api/health', { signal: AbortSignal.timeout(5000) }).then(async (response) => {
          const health = await response.json();
          if (!response.ok || health.app !== 'landrop' || health.pid !== value.pid || health.version !== value.version || health.desktopMode !== 'electron') throw new Error('后台端口与私有进程握手不一致。');
          finish(null, value);
        }).catch(finish);
      };
      const failed = (error) => finish(error);
      const closed = () => finish(new Error(this.lastError || '文件传输后台未能启动。'));
      const finish = (error, value) => {
        clearTimeout(timer);
        this.off('ready', started);
        this.off('startup-error', failed);
        this.off('closed', closed);
        if (error) reject(error);
        else resolve(value);
      };
      this.once('ready', started);
      this.once('startup-error', failed);
      this.once('closed', closed);
      this.child.stdin.write(JSON.stringify({ schema: 1, token: this.secret }) + '\n');
    });
  }

  receive(line) {
    try {
      if (Buffer.byteLength(line) > 65536) throw new Error('后台响应超过协议限制。');
      const message = JSON.parse(line);
      if (!message || typeof message !== 'object' || Array.isArray(message)) throw new Error('后台响应格式无效。');
      if (message.type === 'ready') {
        if (this.ready) throw new Error('后台重复发送实例信息。');
        if (!Number.isInteger(message.port) || message.port < 1 || message.port > 65535 || !Number.isInteger(message.pid) || message.pid < 1 || typeof message.version !== 'string') throw new Error('后台实例身份校验失败。');
        this.ready = message;
        this.base = `http://127.0.0.1:${message.port}`;
        this.emit('ready', message);
      } else if (message.type === 'result') {
        const request = this.pending.get(message.id);
        if (!request) return;
        clearTimeout(request.timer);
        this.pending.delete(message.id);
        if (message.error) request.reject(Object.assign(new Error(String(message.error)), { code: message.code }));
        else request.resolve(message.value);
      } else if (message.type === 'desktop-call') {
        if (!/^[a-f0-9]{32}$/.test(message.id) || !['files', 'folder', 'open-inbox', 'activate', 'shutdown', 'theme'].includes(message.action)) throw new Error('后台桌面请求无效。');
        this.emit('desktop-call', message);
      } else if (message.type === 'error') {
        this.emit('startup-error', Object.assign(new Error(String(message.error || '后台启动失败。')), { code: message.code }));
      }
    } catch (error) {
      this.emit('protocol-error', error);
      if (!this.ready) {
        this.emit('startup-error', error);
        this.child.stdin.end();
      }
    }
  }

  call(method, params = {}, timeout = 20000) {
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('后台请求超时，请重试。')); }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      try { this.send({ type: 'request', id, method, params }); }
      catch (error) { clearTimeout(timer); this.pending.delete(id); reject(error); }
    });
  }

  respond(id, value, error) {
    this.send({ type: 'desktop-result', id, value, ...(error ? { error: String(error.message || error).slice(0, 1024) } : {}) });
  }

  async adminSession() {
    const value = await this.call('session');
    if (!value || typeof value.cookie !== 'string' || value.cookie.length < 32) throw new Error('桌面会话未能建立。');
    this.cookie = value.cookie;
    return value.cookie;
  }

  async fetch(route, options = {}) {
    if (!this.cookie) await this.adminSession();
    if (typeof route !== 'string' || !route.startsWith('/') || route.startsWith('//')) throw new Error('无效的本机请求。');
    return fetch(this.base + route, {
      ...options,
      headers: { 'X-LanDrop': '1', 'X-LanDrop-Desktop': this.secret, Cookie: `landrop=${this.cookie}`, ...options.headers },
      signal: options.signal || AbortSignal.timeout(20000),
    });
  }

  async stop() {
    if (this.closed) return this.exit;
    try { await this.call('shutdown'); }
    catch (error) {
      if (this.closed) return this.exit;
      throw error;
    }
    this.child.stdin.end();
    return this.exit;
  }
}

module.exports = { ServiceClient, workerCommand };
