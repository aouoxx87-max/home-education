# 星芽学园

小学家庭学习网站原型。前端使用 React、TypeScript 和 Vite，后端使用 Python 和 FastAPI。

## 一键启动

准备 Bash、Node.js 22（最低 22.12.0）、npm、uv 和 curl。后端使用 Python 3.11+，可由 uv 自动安装。首次安装依赖需要联网。

在仓库根目录运行以下命令。

```sh
./start.sh
```

脚本会同步 Python 环境、检查前端依赖，然后依次启动 FastAPI 和 Vite。看到「星芽学园已启动」后打开 [学习网页](http://127.0.0.1:5173/)，点击「一键体验」，或用账号 `star` 和密码 `123456` 登录。后端的 [接口文档](http://127.0.0.1:8000/docs) 可单独访问。

前端开发服务器将 `/api` 请求转发到后端。前端代码改动会触发热更新，修改 `backend/app` 内的 Python 文件会重启后端并清空内存会话。按 `Ctrl+C` 同时停止两个服务。

默认端口被占用时，脚本会退出并保留已有服务。可通过环境变量改用其他端口，前端代理会跟随后端端口一起调整。

```sh
FRONTEND_PORT=5174 BACKEND_PORT=8001 ./start.sh
```

### Node.js 与原生依赖

根目录的 `.nvmrc` 指定 Node.js 22，`frontend/package.json` 中的 `engines.node` 限定版本范围。使用 nvm 时，可在仓库根目录执行 `nvm install && nvm use`。Apple Silicon 上也可通过 `brew install node@22` 安装。启动脚本优先使用 `/opt/homebrew/opt/node@22/bin`，再查找 PATH 和 Intel Homebrew 中的兼容版本，仅调整本次启动的环境。

脚本把操作系统、Node.js 进程架构和版本记录在 `frontend/node_modules/.xingya-runtime`。首次运行、运行环境变化、依赖清单更新，或 Vite、Rolldown、TypeScript 校验失败时，脚本会执行一次 `npm ci --include=dev --include=optional`，再校验依赖。重装后仍然失败会在启动服务前退出。请保留 `frontend/package-lock.json`。

手动运行下方的构建和测试命令时，请用 `node -p "[process.platform, process.arch, process.version]"` 核对当前终端与启动脚本打印的环境是否一致。若使用 Apple Silicon 上的 Homebrew 版本，可以在当前终端执行 `export PATH="/opt/homebrew/opt/node@22/bin:$PATH"`。

## 目录结构

```text
start.sh                    本地开发启动入口
frontend/
  src/
    main.tsx                React 挂载入口
    app/                    应用入口、登录状态与基础样式
    api/                    后端请求和接口类型
    components/dialog/      通用弹窗
    layouts/school/         学科导航、栏目切换和个人信息
    pages/
      login/                登录
      math/                 数学，含 papers 试卷上传与校对
      chinese/              语文
      english/              英语
      parent-summary/       家长总结
    features/study/         跨学科的题目、记录、订正进度和页面组件
  public/                   插画、字标和图标
  tests/                    Playwright 浏览器测试
backend/
  app/
    main.py                 注册 API 路由、挂载前端构建产物
    session/                登录、会话与退出
    subjects/
      catalog.py            共享数据模型与记录筛选逻辑
      math/                 数学题库和接口
      chinese/              语文题库和接口
      english/              英语题库和接口
  tests/                    pytest 接口测试
```

### 学科与子菜单

数学默认直接显示自己的历史题卡，上传位于右上角，练习和考试收在「更多」。语文和英语保留原有四个子菜单。家长总结可查看三科各自的每日总结。学科标识在前后端统一为 `math`、`chinese`、`english`。

| 子菜单 | 前端 `frontend/src/pages/<学科>/` | 后端 `backend/app/subjects/<学科>/` | GET 接口 |
|---|---|---|---|
| 历史错题 | `mistakes/index.tsx` | `mistakes/__init__.py` | `/api/subjects/<学科>/mistakes` |
| 最近练习 | `practice/index.tsx` | `practice/__init__.py` | `/api/subjects/<学科>/practice` |
| 近期考试 | `exams/index.tsx` | `exams/__init__.py` | `/api/subjects/<学科>/exams` |
| 数学错题上传 | `math/papers/index.tsx` | `math/papers/` | `/api/subjects/math/papers` |
| 每日总结 | `daily-summary/index.tsx` | `daily_summary/__init__.py` | `/api/subjects/<学科>/daily-summary` |

- 前端在各学科的 `index.ts` 注册页面，`layouts/school/` 负责学科和子菜单切换。页面专用内容放在对应子菜单中，通用界面与订正逻辑放在 `features/study/`。
- 后端在各学科的 `__init__.py` 汇总学科路由，`data.py` 存放该学科的示例题库。同一学科中的题号必须唯一，修改题干时保留原题号以关联订正记录。
- 学习接口需要登录。每日总结接受当天已订正的题号，例如 `GET /api/subjects/math/daily-summary?solved=1&solved=3`。不传题号时返回空记录。

### 数学试卷

一键体验后打开「数学 → 上传错题」，选择或拖入一张 JPG、PNG 试卷（单页，最大 16 MB、2400 万像素），点击缩略图可放大查看。文字方向有误时先旋转。识别完成后从结果页开始校对，也可以稍后通过「最近上传」继续。

- 后端在本机使用 OpenCV 校正照片，使用 RapidOCR 的 ONNX 模型识别印刷体。分题优先使用阿拉伯数字题号和栏位，支持常见算式、简单分数、字母选项及轮廓清楚的插图。无题号时按行距估算。复杂排版、手写、模糊照片、复杂公式和多幅相邻图可能漏识别或分错题。高亮提示基于模型置信度，仍需核对原图。
- 拖动左侧题框及四角调整位置。右侧可编辑题号、题型和内容块，用拖动或上下箭头排序，重新裁剪时在左侧框选配图。点击「保存草稿」或切换题目保存改动，确认后才计入校对进度。直接刷新或跳转学科前请先保存草稿。
- 原卷、校正图和兼容旧页面的裁图保留在文件目录；题目版本与裁剪资源 BLOB、错题关系、作答及出题批次持久化在 SQLite。默认目录为 `~/.xingya/papers`，可用 `XINGYA_PAPER_DIR` 指向独立目录。每个数据目录仅供一个后端进程使用。重启后中断的任务可手动重试。相同图片、输入模式和旋转角度在同一试卷库中复用已有结果。
- 体验账号共用，读取试卷还需要当前浏览器的 `paper_library` HttpOnly Cookie。退出并重新登录后仍能恢复，换浏览器或清除 Cookie 后无法从页面找回。不要在公共设备上上传个人资料。并行预览时可设置不同的 `XINGYA_SESSION_COOKIE` 和 `XINGYA_LIBRARY_COOKIE`，以免同一主机的不同端口覆盖登录会话。

选择「一道题」时整张作为一题、默认勾选；整页默认不选。必要时展开「校对」核实图文和单位，再勾选加入历史。无可信答案只做自主复习，不记错误。首次答对只代表已订正，不自动提升掌握度。后端根据明确确认的风筝几何条件选择拆题模板，不按题号选择。类似题只在主动点击时生成，练习结果不进入原题的订正记录。

数学 V1 的接口、方舟白名单、运行边界、隔离复验命令和五态桌面/手机实图见 [验收记录](docs/acceptance/math-v1/README.md)。

## 本地预览构建产物

如果需要验证构建后的页面，先停止开发服务，再从根目录运行以下命令。此时由 FastAPI 直接提供 [网页和接口](http://127.0.0.1:8000/)。

```sh
npm ci --prefix frontend
npm run build --prefix frontend
cd backend
uv run --frozen uvicorn app.main:app --host 127.0.0.1 --port 8000
```

## 体验范围

- 登录后默认进入数学的历史错题。语文、英语也使用同一套导航，切换学科会换到相应的示例题库。
- 顶部「家长总结」展示当前浏览器中三科当天的订正数量。点击学科行可以查看该科的每日总结。
- 数学按知识点、待订正/已订正筛选；语英示例题库按知识点、掌握状态筛选。最近练习和近期考试可以展开查看对应错题。订正后可看解析，每日总结列出本学科当天订正的题目。
- 示例数据位于 `backend/app/subjects/<学科>/data.py`。历史练习/考试等旧体验栏目仍可使用演示记录；数学 V1 历史题卡不会读入这些记录。练习和考试日期相对于浏览当天生成。
- 旧体验栏目的订正日期和可选的账号名仅保存在当前浏览器的 localStorage 中。订正记录按学科和题号区分，加载旧题目时会迁移以前按题干保存的记录。退出后保留，清除该站点数据可重置。请勿在体验页输入个人密码或学生资料。
- 后端仅提供一个公开体验账号。会话使用 HttpOnly Cookie 和单进程内存，12 小时后或后端重启后失效。真实学生账号和跨设备同步尚未接入。数学试卷与示例题库分别保存，校对不会计入当天的错题订正。

两张原创场景插画的生成记录见 [插画说明](docs/illustrations.md)。

## 测试

在仓库根目录运行后端测试与静态检查。

```sh
(cd backend && uv run --frozen pytest -q && uv run --frozen ruff check . && uv run --frozen ruff format --check .)
```

在前端目录运行浏览器测试。测试脚本先检查类型和构建，再启动独立的 FastAPI 测试服务，使用本机 18641 端口；重启验收另起系统分配的空闲回环端口。

```sh
cd frontend
npx playwright install chromium
npm test
```

如果已安装 Google Chrome，可以直接在前端目录运行 `PLAYWRIGHT_CHANNEL=chrome npm test`。
