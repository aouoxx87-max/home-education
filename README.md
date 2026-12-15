# 星芽学园

小学家庭学习网站原型。前端使用 React、TypeScript 和 Vite，后端使用 Python 和 FastAPI。

## 运行

准备 Node.js 22.12+、npm 和 uv。后端需要 Python 3.11+，可由 uv 自动安装。

在仓库根目录依次运行以下命令，FastAPI 会同时提供网页和接口。

```sh
npm ci --prefix frontend
npm run build --prefix frontend
cd backend
uv run --frozen uvicorn main:app --host 127.0.0.1 --port 8000
```

打开 [星芽学园](http://127.0.0.1:8000/)，点击「一键体验」，或用账号 `star` 和密码 `123456` 登录。

开发时保留后端服务，在另一个终端从仓库根目录运行 `npm run dev --prefix frontend`。打开 [前端开发页](http://localhost:5173/)，Vite 会把 `/api` 请求转发给本机 8000 端口。后端开发可为 uvicorn 添加 `--reload`。

## 体验范围

- 登录后默认进入数学的历史错题。语文、英语也使用同一套导航，切换学科会换到相应的示例题库。
- 历史错题支持按知识点、掌握状态筛选。最近练习和近期考试可以展开查看对应错题。订正后可看解析，每日总结列出本学科当天订正的题目。
- 示例数据位于 `frontend/src/lessons.ts`。每科有 6 道题，其中 2 道预设为已掌握。练习和考试日期相对于浏览当天生成。
- 订正日期和可选的账号名仅保存在当前浏览器的 localStorage 中。退出后保留，清除该站点数据可重置。请勿在体验页输入个人密码或学生资料。
- 后端仅提供一个公开体验账号。会话使用 HttpOnly Cookie 和单进程内存，12 小时后或后端重启后失效。真实学生账号、学习数据持久化和跨设备同步尚未接入。

接口文档见启动后的 [FastAPI 文档](http://127.0.0.1:8000/docs)。两张原创场景插画的生成记录见 [插画说明](docs/illustrations.md)。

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
