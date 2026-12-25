# 星芽学园

小学家庭学习网站原型。前端使用 React、TypeScript 和 Vite，后端使用 Python 和 FastAPI。

## 本分支：方舟视觉试卷预览

本分支基于 `f1093bf`，不读取、迁移或合并旧学习库。安装 Bash、Node.js 22.12+、npm、uv；由运行环境为后端提供 `SEED_API_KEY`（不要把密钥写到仓库）。执行 `./start.sh` 后访问 **[本机方舟预览](http://ark-vision.localhost:8523/)**。若已运行请直接访问；端口被占用时脚本不会停止已有进程。前端构建时移除服务密钥，静态资源由同一个 FastAPI 进程提供。按 Ctrl+C 停止自己启动的进程。

默认数据在 `.vision-private/preview/vision.sqlite3` 与其专属图片目录，可用 `XINGYA_VISION_DIR` 指向其他独立空目录；每库单进程。`ARK_PREVIEW_PORT` 可覆盖预览端口（禁止 8011）。使用独立主机名和专属 Cookie；重启后重新体验，保留同浏览器试卷库。不要在公共设备输入个人资料。

[同图对照、测试记录与局限](docs/acceptance/ark-vision/README.md) · [合成整页](frontend/public/vision-samples/page.png) · [合成单题，先顺时针旋转一次](frontend/public/vision-samples/single-turn-right.png)。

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
| 数学错题截图 | `math/papers/Upload.tsx` | `math/upload/` | `/math/upload/query`（保存：`POST /math/upload`） |
| 原试卷记录 | `math/History.tsx` | `math/papers/` | `/api/subjects/math/papers` |
| 每日总结 | `daily-summary/index.tsx` | `daily_summary/__init__.py` | `/api/subjects/<学科>/daily-summary` |

- 前端在各学科的 `index.ts` 注册页面，`layouts/school/` 负责学科和子菜单切换。页面专用内容放在对应子菜单中，通用界面与订正逻辑放在 `features/study/`。
- 后端在各学科的 `__init__.py` 汇总学科路由，`data.py` 存放该学科的示例题库。同一学科中的题号必须唯一，修改题干时保留原题号以关联订正记录。
- 学习接口需要登录。每日总结接受当天已订正的题号，例如 `GET /api/subjects/math/daily-summary?solved=1&solved=3`。不传题号时返回空记录。

### 数学试卷

一键体验后打开「数学 → 上传错题」，选择、拖入或粘贴一张单帧 JPG/PNG（最大 16 MiB、2400 万像素）。**其他已登录用户也能看到上传的截图。** 请先遮挡姓名、学校等个人信息，并检查图片元数据。预览不会上传，点击「上传并保存」才原样保存完整文件（包括元数据），不识别、不裁剪、不收录到历史错题。所有已登录用户看到相同的最近三张，之前的记录不删除。

新截图存入 `$XINGYA_VISION_DIR/vision.sqlite3` 的 `t_original_question` 表，回看只需有效登录会话，无需试卷库 Cookie。旧版 `originals/` 下的私有截图库不会被读取、合并或删除，旧图不会出现在共享清单中。备份请停服后复制整个数据目录（含已有的 `originals/`），按私有学生资料保管。历史试卷、错题和作答记录仍按试卷库隔离。

历史试卷与截图分开：在「历史错题 → 更多 → 上传记录」打开原试卷，可查看进度、校对或收录。主动重试旧卷时仍须再次查看图片、确认发送到火山方舟；失败不静默重传。
- 在原图上对照题框、图框和裁图，确认标注、单位、同题小问及顺序；支持改字、框选、移块、调整题序和补题。如果有疑点，需明确核对。主动勾选才收录，题卡与详情使用同一版本的配图资源。
- 定向原图保存在独立本地目录。SQLite 保存题目版本和直接裁自原图的 PNG BLOB。识别请求按库与请求 ID 幂等；已人工编辑或对应不清的新候选单列，不覆盖。

选择「一道题」时整张作为一题、默认勾选；整页默认不选。必要时展开「校对」核实图文和单位，再勾选加入历史。无可信答案只做自主复习，不记错误。首次答对只代表已订正，不自动提升掌握度。后端根据明确确认的风筝几何条件选择拆题模板，不按题号选择。类似题只在主动点击时生成，练习结果不进入原题的订正记录。

数学 V1 的接口、方舟白名单、运行边界、隔离复验命令和五态桌面/手机实图见 [验收记录](docs/acceptance/math-v1/README.md)。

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

在前端目录运行浏览器测试。测试脚本先检查类型和构建，再启动独立的 FastAPI 测试服务，默认使用本机 18641 端口。截图上传用例和重启验收另起临时服务，使用独立数据目录和系统分配的空闲回环端口。

```sh
cd frontend
npx playwright install chromium
npm test
```

如果已安装 Google Chrome，可以直接在前端目录运行 `PLAYWRIGHT_CHANNEL=chrome npm test`。
