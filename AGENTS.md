# LanDrop工程约定

这是 Windows 桌面软件，电脑端由 Electron 45 独立窗口承载，手机端扫码后使用浏览器。局域网 HTTP 服务在电脑上运行，不部署公网服务，不自动启动外部浏览器。

本工程属于 Cinna 系列，工程名与应用名均为 LanDrop、开发者 Cinna，统一记录在 project.json。应用界面使用业务名称；系列归属记录在工程元数据和文档中。

- 应用、安装器、卸载器、快捷方式、网页页签、系统窗口及 README 的品牌图标统一从 project.json 指定的原图导出，禁止逐处手工替换成不同版本。
- 更新品牌素材后运行 scripts/export_brand.py，再构建和检查真实 exe、安装器、快捷方式与浏览器资源；resources/brand/manifest.json 记录导出哈希。

- Electron 主进程、受限 preload 与服务进程管理位于 desktop/；严格 TypeScript 网页位于 src/。Python 3.12+ 的 landrop/ 负责 HTTP、配对、共享目录、持久化与传输，service.py 通过私有 stdio 管道启动。结构见 docs/project-structure.md。
- 桌面主窗口在主线程启动。最小化保留在任务栏；标题栏关闭按钮默认进入托盘，设置可改为退出应用。托盘可用后才隐藏，首次说明去向；托盘不可用时回退到任务栏。进入托盘保留服务和传输，明确退出或安装维护请求才清理服务和传输。重复启动只认证并激活原窗口。Electron 仅导航本实例经过认证的回环页面。preload 只提供固定上下文和生命周期状态报告，主进程逐次核验发送窗口、主 frame 与实际来源。桌面管理员 Cookie 还需本实例私有握手证明，手机继续使用临时配对凭据和 HttpOnly Cookie。
- src/ 按 app / api / session / features / ui 划分，服务端是文件与连接状态的事实来源。窗口、托盘、系统选择框和维护由 Electron 管理，Python 后台通过有界命令请求既定桌面操作。
- 管理操作必须是本机管理员会话；手机通过二维码里的临时随机凭据建立会话。
- 不提供任意路径文件读取、命令执行或静态目录浏览。共享目录中的链接与隐藏路径不发布。
- 上传流式写入临时文件，完成后原子保存；取消与失败必须清理。原文件不会被移除共享操作删除。
- 检查：pnpm check、pnpm build、pnpm test、python -m unittest discover -s tests -v。
- 命令入口为 pnpm dev、desktop、check、test、build、build:app、package。build 编译桌面和手机共用网页，build:app 生成 Electron 与自带运行库的 Python 服务载荷，package 生成 Inno 安装包。构建与回退记录放 .packaging/。
- 安装器：scripts/build_installer.py 使用经哈希与发布者校验的 Inno Setup 7.1.0 与共用原生场景界面，位于 installer/inno；界面不依赖 WebView2 或 Python。摘要首页、设置抽屉、安装范围、路径、桌面与开始菜单快捷方式可用，取消安装为红色按钮，完成后按点击启动。公共脚本与原生桥保持三款同步，场景及产品配置独立。test.ps1 与 test-custom.ps1 使用独立 QA 注册项、快捷方式、数据目录和互斥锁。升级仅请求正常退出，不能强制结束旧程序；取消升级恢复旧程序，卸载保留用户数据和安装目录内非应用文件。
- landrop/version.json 是唯一版本来源，网页构建先同步 package.json，再捕获输入指纹，打包时核对一致。交付前比较 .packaging/work/<version>/build-manifest.json 的源码摘要，记录 exe、安装器和源码包的 SHA-256。无 Git 仓库时不虚构 commit。


## 安装包与自动升级

统一入口为 `pwsh -File scripts/deliver.ps1`，仅出包时显式传 `-PackageOnly`。功能/UI修改验证通过后默认交付并升级本机已有日常安装；首次安装仍需用户明确发起。先等待现有任务、正常退出并验证旧版恢复资料，不能强杀。升级后核对真实安装并恢复此前运行/托盘/关闭状态。

用户可见的 `installers/` 只放最新安装必需文件，文件名为 `<Product>-<version>-windows-x64-setup.exe`。校验、构建记录、准确源码快照、候选载荷和回退材料放 `.packaging/`；默认不产生公开便携包、源码ZIP或安装器旁车文件。保持当前版及上一实际可用版；无本机安装时以上一已验证交付版为基准。新包及适用的日常升级验证成功后才按归属清单清理更早产物，未知文件、其他目标和用户资料保留。不能直接清空 dist/build/release。

共享的 `cinna-*`、`deliver.ps1`、`complete-delivery.ps1`、`verify-delivery.ps1`、`verify-rollback.ps1`、发布脚本和 Inno 公共文件以三仓镜像维护，修改时核对一致性。涉及产物整理运行共用 Node 测试；涉及升级/安装器变更运行隔离安装与恢复检查。部署到日常安装前，真实旧/新程序在合成数据上的读写回退检查必须通过。安装器事务取消恢复不等同安装完成后的安全降级；未证明数据安全时停止并报告。

线上发布沿用当前任务授权，默认只上传安装必需文件，保留每个目标的最新版与上一已验证发布版；不删除Git标签/历史，也不删除仍承载其他平台或未知资产的整条Release。交互安装器的“打开应用”仍由用户点击，自动升级的状态恢复由外层交付流程负责。详见 `docs/packaging.md`。
