# 笑笑错题本 · 共享原图

首页直接进入「上传错题」，无需账号。可选取或拖入单张 JPG / PNG，也可在页面粘贴图片。截屏时，Mac 按 Control+Shift+Command+4，Windows 按 Win+Shift+S，回到页面按 ⌘V 或 Ctrl+V 粘贴。只有点击「上传并保存」才会发送文件。

**所有能打开本页的人都可以查看最近三张原图。** 本机不同使用者共享同一个库。原图及其元数据会完整保留，请先遮挡姓名、学校等个人信息。最近三张是展示范围，数据库保留全部历史。页面不识别、不裁剪、不自动收录。保存结果不明时先刷新并核对，避免重复上传。

「错题本」「练习与考试」「家长总结」暂未开放。四个入口分别使用 `#upload`、`#mistakes`、`#practice`、`#summary`。旧书签 `#math/upload`、历史详情和未知地址均回到上传页。旧的学科、试卷、登录和学习接口已移除。

## 本机运行

需要 Node.js 22.12+（22.x）、npm、uv 和 Python 3.11+。在项目根目录运行 `./start.sh`，按终端提示打开本机地址。脚本按锁文件安装依赖、构建前端，用 Uvicorn 在 `127.0.0.1` 提供静态文件和四个接口。默认地址为 `http://ark-vision.localhost:8523/`，沿用 `.vision-private/preview/vision.sqlite3`，端口占用时退出。可用 `ARK_PREVIEW_PORT` 和 `XINGYA_VISION_DIR` 分别指定端口和私有目录。临时验证请同时使用空闲端口和独立目录。

```sh
ARK_PREVIEW_PORT=18765 XINGYA_VISION_DIR="$(mktemp -d)" ./start.sh
```

仅在私有目录建立或复用 `vision.sqlite3` 的 `t_original_question` 和索引 `original_recent`。表中保存自增主键 `question_id INTEGER`、原始 `image BLOB`、默认 UTC `create_time TEXT` 和状态 `status BIGINT DEFAULT 0`。启动时仅为兼容的旧三列表追加状态列，保留已有状态和原图，不恢复任务，不修改旧卷或迁移旧私图库。发现旧 `papers.sqlite3`、不可读库或不兼容的原图结构时请检查目录与备份，勿重置数据库。直接运行后端未配置目录时默认使用 `~/.xingya/ark-vision`。私有目录应放在站点、开发目录和静态资源之外。

## 请求边界

只使用回环监听及 `--no-proxy-headers`。Host 必须是实际监听端口上的 `127.0.0.1`、`localhost`、`ark-vision.localhost` 或 `[::1]`。仅 `POST /upload` 和 `GET /upload/query` 必须携带 `X-Xiaoxiao-Request: 1`。POST 必须带同源 Origin，GET 可省略，提供时须与协议、主机和端口完全一致。Sec-Fetch-Site 如存在必须为 same-origin。Referer 如存在须同源。不开 CORS，不支持跨站预检，不使用 Cookie 或会话。前端不携带凭据、不跟随重定向、不自动重发。以上措施限制浏览器跨站访问，无法防范能直接访问本机服务或文件的恶意进程。

| 请求 | 输入 | 成功响应 |
| --- | --- | --- |
| POST `/upload` | multipart/form-data，唯一文件字段 `image`，单帧 JPEG 或 PNG，最多 16 MiB、2400 万像素，含表单开销总限 16 MiB + 64 KiB | 201 JSON，正整数 `question_id` 和 UTC 秒级 `create_time`（以 Z 结尾） |
| GET `/upload/query` | 无业务参数 | 200 multipart/form-data，文本 `items` 是 JSON 数组，每项含上述两字段和 `image`，对应名为 `image_<编号>` 的文件分段。空库为 `[]` |
| GET `/picture/identifucation` | 无查询参数、无请求体 | 200 `text/plain; charset=utf-8`，原样返回模型输出 |
| GET `/picture/generate` | 仅一个必填字符串查询参数 `data`，无请求体 | 200 `text/plain; charset=utf-8`，包含 SVG 时仍为纯文本，不渲染或执行 |

### 模型接口

**这两个 GET 都会将固定的桌面文件「应用题.png」发往火山方舟，可能产生费用。** 生成接口还会发送题目详情。请先确认图片和题目可外发。它们不使用上传库中的图片，打开页面、上传或回看均不会触发模型。两个接口无需自定义头，旧客户端也可继续携带原标记。

```sh
curl --noproxy '*' http://127.0.0.1:8523/picture/identifucation
curl --noproxy '*' --get --data-urlencode 'data=已知 A + B = 8，画出线段图。' http://127.0.0.1:8523/picture/generate
```

识别使用试题系统提示词和指令 `请按系统规则处理输入材料。`。生成使用独立的绘图系统提示词，指令为 `请按系统规则处理输入材料。题目详细内容为：{data}`，其中 `{data}` 替换为 URL 解码后的原文，保留首尾空白、特殊字符和换行。两者均先发送独立的系统消息，再在同一条用户消息中依次放入固定图片和指令。返回完整模型文本，调用方应按不可信文本处理，切勿插入页面执行。

`data` 位于 URL 中，可能留在命令历史、客户端记录、代理或访问日志里。请勿传入敏感题目或个人信息，使用 `--data-urlencode` 对加号、百分号、换行等编码。启动脚本关闭访问日志。应用对生成请求设置 `Referrer-Policy: no-referrer`，两个模型接口均使用 `nosniff` 和 `private, no-store`。

两个模型接口校验回环、Host 和来源，拒绝重复的 Host、Origin、Referer、Sec-Fetch-Site、Sec-Fetch-Mode 和 Sec-Fetch-Dest。若提供 `Sec-Fetch-Mode`，只接受 `cors` 或 `same-origin`，若提供 `Sec-Fetch-Dest`，只接受 `empty`。携带 `Sec-Fetch-User`、预取或预渲染提示的请求会被拒绝。图片、脚本、iframe 和 no-cors 请求带有这些加载特征时无法触发模型。省略所有来源与加载特征的请求无法与普通本机命令行请求区分。

来源或加载方式被拒返回 403。识别附带查询参数、生成缺失或重复 `data`、`data` 为空或全为空白、生成附带额外参数，以及任一接口携带非空请求体均返回 400。只有通过校验才按需读取 `SEED_API_KEY` 和图片。密钥缺失返回 503，图片不可读或为空返回 500，上游失败、未完成或无有效文本返回 502。

两个接口在同一应用生命周期中复用客户端。HTTPX 的连接、读取、写入和等待池连接分别使用 60 秒超时，不能据此推断请求总耗时。SDK 自动重试与重定向均已禁用。**超时后上游仍可能执行和计费，请勿自动重发。**

排查时可在后端终端查找 `model_request` 警告。日志只记录操作 `identify` 或 `generate`、从模型服务开始准备请求到捕获异常的 `elapsed_ms`，以及以下两类信息之一。请勿提供请求 URL、题目、密钥或原图。

- 本地返回 504 时，`timeout_phase` 表示 `connect`（连接）、`read`（等待响应数据）、`write`（写入）或 `pool`（等待可用连接）。`sdk_unknown` 与 `unknown` 表示 SDK 或运行时未提供可识别的阶段。
- 上游明确返回 HTTP 错误时，`upstream_status` 记录其状态码，包括 408、504 等。本地仍返回 502。若外层网关或调用方先超时，应用侧可能没有对应的超时记录。

### 上传与回看

上传查询按 `create_time DESC, question_id DESC LIMIT 3` 读取。成功和错误均使用 `Cache-Control: private, no-store`。错误返回 `detail`，来源拒绝 403，过大 413，格式不支持 415，内容或表单无效 422，存储故障 500。无旧路径别名或重定向。OpenAPI 可在进程内通过 `app.openapi()` 检查，未开放在线文档。

## 开发与回归

在项目根目录安装依赖并运行测试。Playwright 需已安装 Chromium，可用 `PLAYWRIGHT_EXECUTABLE_PATH` 指定浏览器可执行文件。每个用例都启动独立回环子进程及临时库，使用合成图片。

```sh
(cd backend && uv sync --locked && uv run --locked ruff check . && uv run --locked ruff format --check . && uv run --locked pytest -q)
(cd frontend && npm ci --no-audit --no-fund && npm test)
git diff --check
```

开发时在两个终端分别运行以下命令。后端显式放行同一开发端口，Vite 只代理两条精确路径并保留浏览器的 Host 和 Origin。用 `http://127.0.0.1:5173/` 打开。正式启动脚本会清除开发端口。

```sh
XINGYA_VISION_DIR="$(mktemp -d)" XINGYA_VITE_PORT=5173 backend/.venv/bin/python -m uvicorn app.main:app --app-dir backend --host 127.0.0.1 --port 8000 --no-access-log --no-proxy-headers
BACKEND_PORT=8000 XINGYA_VITE_PORT=5173 npm --prefix frontend run dev
```

- 后端检查实际路由、OpenAPI、旧路径无写入、访问限制、文件校验、并发与事务、三条排序和合成历史库重启兼容性。模型接口仅用模拟 SDK 和合成图片验证。
- 前端检查类型与生产构建、真实 dist 和 Vite、菜单及请求次数、三种输入、放大与焦点、回执与竞态、跨浏览器共享及大图释放。
- `docs/acceptance` 中的旧版识别记录、截图和校验和只用于追溯。
