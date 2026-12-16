# 星芽学园

小学家庭学习网站原型。前端使用 React、TypeScript 和 Vite，后端使用 Python 和 FastAPI。

## 一键启动

准备 Bash、Node.js 22.12+、npm、uv 和 curl。后端使用 Python 3.11+，可由 uv 自动安装。首次安装依赖需要联网。

在仓库根目录运行以下命令。

```sh
./start.sh
```

脚本会同步 Python 环境，首次启动或前端依赖清单更新时执行 `npm ci`，然后依次启动 FastAPI 和 Vite。看到「星芽学园已启动」后打开 [学习网页](http://127.0.0.1:5173/)，点击「一键体验」，或用账号 `star` 和密码 `123456` 登录。后端的 [接口文档](http://127.0.0.1:8000/docs) 可单独访问。

前端开发服务器将 `/api` 请求转发到后端。前端代码改动会触发热更新，修改 `backend/app` 内的 Python 文件会重启后端并清空内存会话。按 `Ctrl+C` 同时停止两个服务。

默认端口被占用时，脚本会退出并保留已有服务。可通过环境变量改用其他端口，前端代理会跟随后端端口一起调整。

```sh
FRONTEND_PORT=5174 BACKEND_PORT=8001 ./start.sh
```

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
      mistakes/             历史错题
      practice/             最近练习
      exams/                近期考试
      daily-summary/        每日总结
    features/study/         共享题库、订正进度、题目与记录组件
  public/                   插画、字标和图标
  tests/                    Playwright 浏览器测试
backend/
  app/
    main.py                 注册 API 路由、挂载前端构建产物
    session/
      router.py             会话接口与 Cookie
      schemas.py            请求和响应模型
      service.py            体验账号校验与会话管理
  tests/                    pytest 接口测试
```

每个页面的入口是 `pages/<页面>/index.tsx`，专用样式与页面放在一起。练习和考试各自定义页面内容，复用 `features/study/LessonRecords.tsx`。新增学习栏目时，在 `layouts/school/index.tsx` 中接入菜单和页面。后端按业务建包，在 `app/main.py` 中注册路由。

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
- 历史错题支持按知识点、掌握状态筛选。最近练习和近期考试可以展开查看对应错题。订正后可看解析，每日总结列出本学科当天订正的题目。
- 示例数据位于 `frontend/src/features/study/lessons.ts`。每科有 6 道题，其中 2 道预设为已掌握。练习和考试日期相对于浏览当天生成。
- 订正日期和可选的账号名仅保存在当前浏览器的 localStorage 中。退出后保留，清除该站点数据可重置。请勿在体验页输入个人密码或学生资料。
- 后端仅提供一个公开体验账号。会话使用 HttpOnly Cookie 和单进程内存，12 小时后或后端重启后失效。真实学生账号、学习数据持久化和跨设备同步尚未接入。

两张原创场景插画的生成记录见 [插画说明](docs/illustrations.md)。

## 测试

在仓库根目录运行后端测试与静态检查。

```sh
(cd backend && uv run --frozen pytest -q && uv run --frozen ruff check . && uv run --frozen ruff format --check .)
```

在前端目录运行浏览器测试。测试脚本先检查类型和构建，再启动独立的 FastAPI 测试服务，使用本机 8011 端口。

```sh
cd frontend
npx playwright install chromium
npm test
```

如果已安装 Google Chrome，可以直接在前端目录运行 `PLAYWRIGHT_CHANNEL=chrome npm test`。
