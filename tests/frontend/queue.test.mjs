import assert from 'node:assert/strict';
import test from 'node:test';
import { UploadQueue } from '../../landrop/web/assets/features/uploads.js';
import { uploadLimit } from '../../landrop/web/assets/api.js';

function queue(t) {
  const values = new Map();
  const target = {
    classList: { toggle() {} },
    querySelector() {
      return null;
    },
    contains() {
      return false;
    },
  };
  const globals = {
    HTMLElement: class {},
    window: { visualViewport: { height: 800 } },
    document: { activeElement: null, body: { dataset: { role: 'phone' } } },
    sessionStorage: { getItem: (key) => values.get(key) ?? null, setItem: (k, v) => values.set(k, v) },
  };
  for (const [key, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => {
      if (old) Object.defineProperty(globalThis, key, old);
      else delete globalThis[key];
    });
  }
  let commits = 0;
  const instance = new UploadQueue(
    target,
    async () => {
      commits++;
    },
    () => {},
  );
  return { instance, target, values, commits: () => commits };
}

test('oversized files cannot be retried and queue recovery does not claim unsent files were saved', async (t) => {
  const { instance, target, values } = queue(t);
  instance.add([{ name: 'oversized.dat', size: uploadLimit + 1 }]);
  const [failed] = instance.tasks;
  assert.equal(failed.phase, 'failed');
  assert.equal(failed.file, undefined);
  assert.doesNotMatch(target.innerHTML, /retry-upload/);
  instance.retry(failed.id);
  assert.equal(instance.tasks.length, 1);
  assert.deepEqual(JSON.parse(values.get('landrop.upload-tasks.v1')), []);
});

test('retry reuses the failed slot even at capacity, repeated clicks never duplicate an upload', async (t) => {
  const { instance, commits } = queue(t);
  const data = { name: 'sample.bin', size: 6 };
  instance.tasks = Array.from({ length: 100 }, (_, i) => ({
    ...data,
    id: i.toString(16).padStart(32, '0'),
    phase: 'failed',
    percent: 0,
    message: 'failed',
    file: data,
  }));
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const input = JSON.parse(options.body);
    calls.push(input.id);
    return Response.json({
      ...input,
      phase: 'completed',
      received: input.size,
      savedName: input.name,
      shared: false,
      error: '',
    });
  });
  const id = instance.tasks[50].id;
  instance.retry(id);
  instance.retry(id);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(instance.tasks.length, 100);
  assert.notEqual(instance.tasks[50].id, id);
  assert.equal(calls.length, 1);
  assert.equal(commits(), 1);
  assert.equal(instance.tasks[50].phase, 'done');
  assert.equal(instance.tasks[50].percent, 100);
  assert.equal(instance.tasks[50].file, undefined);
});

test('cancelling a queued item needs no second upload and preserves the active recovery record', async (t) => {
  const { instance, values } = queue(t);
  let release;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const input = JSON.parse(options.body);
    await pending;
    return Response.json({
      ...input,
      phase: 'completed',
      received: input.size,
      savedName: input.name,
      shared: false,
      error: '',
    });
  });
  instance.add([
    { name: 'a', size: 1 },
    { name: 'b', size: 1 },
  ]);
  await instance.cancel(instance.tasks[1].id);
  const waiting = JSON.parse(values.get('landrop.upload-tasks.v1'));
  assert.deepEqual(
    waiting.map((t) => t.name),
    ['a'],
  );
  assert.equal(instance.tasks[1].phase, 'cancelled');
  release();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(instance.tasks[0].phase, 'done');
  assert.deepEqual(JSON.parse(values.get('landrop.upload-tasks.v1')), []);
});

test('expired pairing clears names, accessibility content and recovery metadata even if a previous request finishes later', async t => {
  const {instance, target, values} = queue(t);
  let release;
  const pending = new Promise(resolve=>{release=resolve});
  t.mock.method(globalThis,'fetch',async (_url,options)=>{
    const input=JSON.parse(options.body);
    await pending;
    return Response.json({...input,phase:'completed',received:input.size,savedName:input.name,shared:false,error:''});
  });
  instance.add([{name:'old-session.txt',size:18}]);
  assert.match(target.innerHTML,/old-session.txt/);
  assert.equal(JSON.parse(values.get('landrop.upload-tasks.v1')).length,1);
  instance.revoke();
  release();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(target.innerHTML,'');
  assert.equal(target.hidden,true);
  assert.deepEqual(instance.tasks,[]);
  assert.deepEqual(JSON.parse(values.get('landrop.upload-tasks.v1')),[]);
});
