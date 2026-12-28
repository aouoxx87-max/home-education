# 笑笑错题本 · 共享原图

首页直接进入「上传错题」，无需账号。可选取或拖入单张 JPG / PNG，也可在页面粘贴图片。截屏时，Mac 按 Control+Shift+Command+4，Windows 按 Win+Shift+S，回到页面按 ⌘V 或 Ctrl+V 粘贴。只有点击「上传并保存」才会发送文件。

**所有能打开本页的人都可以查看最近六张原图、发起单题识别、删除题卡，也可以按来源编号查看、编辑历史题目并对照仍保留的原图。** 本机不同使用者共享同一个库。原图及其元数据会完整保留，请先遮挡姓名、学校等个人信息。六张是展示上限，更早的记录仍然保留，删除后从历史记录补位。保存结果不明时先刷新并核对，避免重复上传。

默认选择「错题截图」，一张图里有多道题时可切换到「多题截图」。两种类型都支持预览、替换、移除和确认保存。保存以点击时的图片和类型为准，期间切换类型不会改变本次提交，回执也不会清除新选的图。每张图完整保存为一条记录，成功后刷新最近六张。错题截图提供「题目识别」和「题目审核」，多题截图提供「多题识别」入口。两种上传都不自动调用模型。点题卡图片可放大和切换，左上角圆圈 × 会直接删除该编号原图。**点击「题目识别」或在审核页点击「确认生成」会把对应原图发送到方舟，可能产生费用。详情页点击「生成动画讲解」会发送已保存的题干、解析、答案和静态 SVG，也可能产生费用。** 删除不能撤回已发送的请求。按卡识别成功后会在本机保存完整识别原文。需要配图的题目可能再发送一次同一张原图和题干，产生额外模型费用。删除原图不会删除已保存的题目。

「智能分析」「家长总结」暂未开放。四个入口分别使用 `#upload`、`#mistakes`、`#practice`、`#summary`。旧书签 `#math/upload`、历史详情和未知地址均回到上传页。旧的学科、试卷、登录和学习接口已移除。

## 多题识别

在最近上传点击「多题识别」进入 `#multi?id=原图编号`。进入、刷新、返回或放大只读取原图与已有进度。**点击「开始分题」或「重新分题」会把整张原图发送到方舟一次，确认识别并保存时每道选中题的裁切图会单独发送一次，按需配图可能再发送一次，均可能计费。** 请先遮挡个人信息。删除或离开不能撤回已发请求。

- 按阅读顺序展示题目。红框代表模型辨认的批改痕迹，不能代替人工判断。「只看错题」仅展示有标记的题，全选和批量提交只作用于当前可见、已定位且未提交的题目。点击题框或卡片可互相定位。
- 用「调整题框」移动或拖动四角，缺框时在原图上拖出新框。可删除或补至四框。通常只有当前页面保留未提交的选择和调整。移除分题时会额外保存该题的勾选和题框，以便撤销。按方向修正后的完整位图取像素，左上向下取整，右下向上取整，多框按顺序靠左纵向拼接，空白处填白，不截取框间内容。
- 「确认分题」先在浏览器 Canvas 生成实际提交文件，默认 PNG，超过 16 MiB 时改用 JPEG，仍过大或超过 2400 万像素需调整。只有预览中的「确认识别并保存」才按题提交，最多两题并发。离开后不继续发排队项。回执不明先刷新，失败项单独点击「重试本题」再确认。已入库题可按独立原图编号进入审核。
- 分题提示词直接引用 `multi_system_prompt.system_prompt`。用户消息为本卡原图和「请按系统规则找出图片中的每一道题及其位置，只输出 JSON。」。结果含 quality、按阅读顺序的 questions。保留 label、text、section、hasFigure、hasMistakeMark、isListening、unclear、partial 和 regions。每框 x、y、w、h 是 0 到 1000 的整数，宽高必须为正且不越界。无有效定位时整题待补框，不猜测位置。

### 删除与撤销分题

- 点击右侧题卡的圆圈 ×「删除该分题」，保存成功后隐藏这道题及左侧全部题框、预览和待提交项。只看错题时也按原始位置操作，其他题不改号。题数、已选、全选与筛选结果随之更新。筛选无匹配时可切回全部，全部移除时可从提示条撤销。
- 移除记录随本次分题快照保存在本地。刷新或重新打开后仍隐藏，提示条可选择恢复哪一道题。撤销恢复原顺序、当时的勾选和手调题框。已退出队列的题不会自动重发。若移除失败，保留题目并提示核对，待发队列中的该题需重新确认。
- 正在调整或准备裁图时先完成操作。识别中及已入库题不能移除，识别失败的题可移除。只修改分题结果，不删除上传图、裁图或错题本记录，也不调用模型。确认和移除在同一 SQLite 写锁下核对版本和进度。移除后再撤销也会使旧预览失效，旧页面应刷新再提交。

### 分题数据

同一私有 SQLite 和启动事务内新增下表，已有原图与题目表结构不变。模型均在写事务外调用。

| 表 | 字段与约束 |
| --- | --- |
| `t_multi_split` | `parent_id INTEGER PRIMARY KEY` 对应 multi 原图编号，`version INTEGER` 按次递增，`phase TEXT` 为 processing、ready 或 failed，没有记录时查询返回 idle。成功后 `result TEXT` 保存经校验的 JSON。每项可带 `visibility`，含 removed、revision、selected、regions 与 attempt，历史默认未移除、修订 0。移除和撤销均只递增该题修订，数组位置不变。`width/height INTEGER` 为方向修正后的整图宽高。启动只把中断的分题标为 failed。 |
| `t_multi_crop` | `parent_id INTEGER` 与从 0 开始的 `position INTEGER` 组成主键，题号文字可以重复。`origin_id INTEGER UNIQUE` 指向独立 single 裁图，`regions TEXT` 保存已提交的有序框 JSON，`attempt INTEGER` 记录认领次数。 |

裁图写入 `t_original_question` 并在同一事务置 1，按来源关联 `t_question.origin_id`。最近六张和上传页的按编号操作排除内部裁图。子题状态仍用 0、1、2 区分未入库、进行中和已入库。重试仅允许当前次数且状态为 0 的子题，沿用其裁图编号。单题入库和 1→2 仍同事务提交。删除整图同事务移除分题结果和未入库的裁图，迟到响应无法复活它们。已入库题目的裁图和来源关系独立保留。


## 我的错题本

点击「错题本」或打开 [我的错题本](http://ark-vision.localhost:8523/#mistakes)。每条识别成功写入 `t_question` 的题目按主键计入一次，历史题目同样收录。未识别的原图不计入，原图删除后已收录的题目仍保留。「添加错题」进入现有上传页。

总览按实际学科展示题数及待复习、复习中、已掌握三态，空学科归「未分类」。掌握率为已掌握数除以总数，四舍五入为整数百分比，空库显示 0%。最近收录跨科取三道题，按 `create_time DESC, id DESC` 排列。审核、配图和复习不改变收录顺序。

点击学科进入单科列表，「查看全部」进入跨科列表。搜索匹配题干或知识点，筛选按完整标签或星级匹配。四个页签显示选择状态前的全量计数，「显示」为状态筛选后的总量。默认每页 12 题，点击题卡按来源编号打开全文，返回保留条件、页码和滚动位置。题干按完整 Markdown 和公式渲染后截断，配图使用与审核页相同的隔离渲染。

进入详情与默认展开不改状态。主动重新展开解析或首次实际播放讲解才将待复习改为复习中，同次打开只推进一次。暂停、重播、跳步、编辑或放大均不推进，已掌握不降级。「标熟」直接设为已掌握，「再复习」恢复待复习。提示条可撤销至操作前状态，即使题卡已移出当前列表。共享库的其他使用者也能改进度，发生冲突时重新读取最新状态，不自动覆盖。

**删除题目**　在最近收录、单科或全部列表中，点击题卡右上角圆圈 ×，或聚焦后按 Enter / 空格，可直接永久删除这一题及其答案、解析、配图和复习记录。鼠标悬停只改变图标颜色并显示「删除题目」。删除对所有使用者生效，不能用复习提示条撤销。上传页左上角的 × 仍只删原图。

删除后保留上传原图，有原图时恢复「题目识别」，不会自动识别。最近三题自动补位，列表保留筛选和排序，末页删空时回退，计数及掌握率随数据刷新。未确认删除时保留题卡并提示刷新核对。若已删除但刷新失败，点击重试只会重新查询。

### 错题详情 V1

最近收录、单科和全部列表都进入 `/#notebook/detail?id=题目ID&origin_id=来源编号`。查询按来源读取，客户端同时核对题目主键。原图已删除也能查看已有题，旧链接不会显示同一原图重新识别的新题。浏览器历史保留来源、筛选、排序、页签、页码和卡片位置。返回时优先定位原卡，再找相邻题，末页删空时回退。直接打开没有来源的链接，页头返回总览。

左栏可单独编辑题干，放大安全配图并查看知识点。题干保存不改其他审核字段，不触发重绘。右栏按自然段落、列表与小问展示解析，保留表格与公式，正确答案单列。详情页「删除」需一次确认，删除成功随即清除本题记录、丢弃讲解并回到来源。失败保留当前草稿。

「错题记录」每题一份，支持多行文本、取消编辑和清空后保存。**本机共享库的使用者均能查看和修改同一题的记录。** 记录不进入列表、模型请求或内容版本，也不参与标准答案与复习状态的更新。多端同时保存记录时以最后一次成功写入为准。

详情页优先加载本题已有的 SVG 动画，刷新或再次进入不会调用模型。没有有效动画时才显示「生成动画讲解」，缺少解析时先提示补充。只有点击才会提交生成请求。同题在途时不重复生成，超时或断开连接不能撤回上游请求，不自动重试。

生成成功后直接显示首帧。播放器按浏览器原生 SMIL 时间轴播放图形和字幕，同步显示旁白文字。可暂停、继续、重播，点击步骤按旁白起始秒数跳转并暂停。离页、删除或内容版本变化时停止旧播放，切回页面重新同步并保留编辑草稿。

**中文语音讲解**　在「我的错题本 → 错题详情 → 动画讲解」的播放按钮旁切换「语音开 / 关」。默认开启，打开详情不会朗读。点击播放或重播后，已保存和新生成的动画都按 SVG 时钟与 `metadata#narration` 的 `begin` 朗读当前步的 `text`。暂停和继续同步控制本步语音，切步时停止未完成的讲稿，跳步后等继续播放再朗读。关闭、结束、离页或换题会停止本播放器朗读。

浏览器通过 `speechSynthesis` 和 `SpeechSynthesisUtterance` 优先使用本机 zh-CN 普通话音色，再选其他本机中文音色。若只有网络中文音色，界面会提示浏览器可能将当前步骤的讲稿交给联网语音服务处理。语音功能不另调模型、不改 SVG、不新增后端接口或存储。浏览器限制发声时可点「点击开启语音」。无中文音色、缺少有效讲稿或浏览器不支持语音时仍可观看已加载的动画与字幕。语音队列由浏览器共享，已有其他朗读时会让出队列。

## 错题审核

最近上传中，状态 2 的题卡可点击「题目审核」。缩略图只用于放大。页面地址为 `/#review?origin_id=原图编号`，刷新后仍按同一来源查询，不依赖最近六张的顺序。页头展示题目主键和已有难度，点击题目 ID 可复制。返回最近上传时恢复滚动位置。仅在点击「查看原图」或「对照原图」后单独查询图片。原图已删除时仍可编辑题目，缺少题目时显示「暂无识别结果」，可返回或重试。

左栏依次为题目、配图、答案，右栏为解析。静态 SVG 配图保留原有 viewBox，随卡片等比缩放。无图或加载失败时保留简短提示，仍可编辑文字。

点击配图卡右上角「重新生图」，可对照当前配图和上传原图，编辑完整的多行用户提示词。打开或取消不调用模型、不写库。**「确认生成」会将该题上传原图及完整提示词发送给模型，可能收费。** 成功后立即替换配图并记录本次提示词，无需另行保存，不影响正文草稿。失败保留输入和旧图，可手动调整。未收到回执时应先核对结果，避免重复计费。

点击知识点旁的铅笔可增删改标签。中英文逗号都可分隔，保存时逐项去掉首尾空白和空项，按原顺序用英文逗号连接。题目、答案和解析可独立编辑、取消和实时预览。选中文字点「插入行内公式」或「插入独立公式」即可包裹公式标记，如 `$\frac{1}{2}$` 和 `$$14\times16=224\text{（平方米）}$$`。本地 markdown-it 与 KaTeX 处理表格、列表、多行文本和公式，错误公式就地标出。禁用原始 HTML、资源链接和 KaTeX 信任模式。

「应用修改」只收起编辑区。「保存」才会提交四项最新原文，包括尚未收起的输入框。可主动清空，失败时保留输入，未保存离开需确认。保存不会标记审核通过，不触发模型、识别或配图。多人编辑同一题时以最后一次成功写入为准。

## 本机运行

需要 Node.js 22.12+（22.x）、npm、uv 和 Python 3.11+。在项目根目录运行 `./start.sh`，按终端提示打开本机地址。脚本按锁文件安装依赖、构建前端，用 Uvicorn 在 `127.0.0.1` 提供静态文件及接口。默认地址为 `http://ark-vision.localhost:8523/`，沿用 `.vision-private/preview/vision.sqlite3`，端口占用时退出。可用 `ARK_PREVIEW_PORT` 和 `XINGYA_VISION_DIR` 分别指定端口和私有目录。临时验证请同时使用空闲端口和独立目录。

```sh
ARK_PREVIEW_PORT=18765 XINGYA_VISION_DIR="$(mktemp -d)" ./start.sh
```

私有目录的 `vision.sqlite3` 由原图和题目共用。`t_original_question` 使用索引 `original_recent`，表中保存自增主键 `question_id INTEGER`、原始 `image BLOB`、默认 UTC `create_time TEXT`、状态 `status BIGINT DEFAULT 0` 和分类 `type TEXT NOT NULL DEFAULT 'single'`。启动时为兼容的旧三列表追加状态和类型列，已有状态的四列表只追加类型列。历史原图按 `single` 读取，不重建表、不重写图片。服务在整个生命周期使用 POSIX 目录锁独占原图目录，在接收请求前只把遗留的识别中状态 1 复位到 0，保留已完成状态 2，不自动重发，不修改旧卷或迁移旧私图库。发现旧 `papers.sqlite3`、不可读库或不兼容的原图结构时请检查目录与备份，勿重置数据库。直接运行后端未配置目录时默认使用 `~/.xingya/ark-vision`。私有目录应放在站点、开发目录和静态资源之外。

### 题目存储

`question_module` 负责解析、存储和审核题目。启动时在原图库的同一初始化事务中按需创建 `t_question`，已有表只追加缺少的列，不重建。对已有题目，分批从保存的 `context` 补齐下表五个新字段中仍为 NULL 且可提取的值；不覆盖已有值，不改原文、来源、原图状态或时间。回填成功后在同一事务内将 SQLite `user_version` 从 0 标记为 1，后续启动跳过历史回填。该迁移不调用模型，也不会为没有题目记录的已完成原图补造题目。

| 字段 | SQLite 类型及用途 |
| --- | --- |
| `id` | INTEGER PRIMARY KEY AUTOINCREMENT，64 位自增主键 |
| `origin_id` | BIGINT NOT NULL UNIQUE，对应 `t_original_question.question_id`，只记录来源编号，不级联删除 |
| `subject` | VARCHAR，取 `<subject>` 的内容 |
| `tags` | VARCHAR，取 `<knowledge_points>` 的内容 |
| `context` | TEXT NOT NULL，完整的模型输出文本，保留全部标签、空白、换行和反斜线 |
| `svg` | TEXT，当前配图，仅保存通过静态筛选的完整 SVG。未配图时为 NULL |
| `user_prompt` | TEXT，可空，首次自动配图或重新生图成功时与 SVG 同事务写入的完整用户提示词。启动仅按需加列，不批量回填 |
| `create_time`、`update_time` | TEXT，写入时均由 CURRENT_TIMESTAMP 生成 UTC 秒级时间 |
| `difficulty_stars` | INTEGER，同名标签中的 1–5 单个数字；无效时为 NULL |
| `sub_questions` | TEXT，同名标签中的合法 JSON 数组，包含 `[]`，保留数组原文及顺序；不是数组或 JSON 不合法时为 NULL |
| `question_text` | TEXT，同名标签中的完整题干，含图示段落（若有） |
| `answer_text` | TEXT，同名标签中的答案 |
| `analysis` | TEXT，同名标签中的多段解析 |
| `svg_animation` | TEXT 可空，旧库启动时追加，默认 NULL。保存完整动态 SVG，独立于静态 `svg`，删除随题清除 |
| `record_text` | TEXT NOT NULL DEFAULT ''，每题一份个人记录，兼容追加，旧题默认空，删除随题清除 |
| `review_status` | TEXT NOT NULL DEFAULT 'pending'，限定 pending、reviewing、mastered。启动按需加列，新旧题默认待复习。复习只写此列，独立于原图 status，不写 update_time，不增加副本或统计表 |

初次识别或迁移时，各字段分别取第一对对应标签中的多行文本，只去掉首尾空白，保留内部换行、Markdown、标点和公式反斜杠。缺失、未闭合或空白字段写为 NULL，不影响其他字段或 `context`。数学公式无需满足 XML 语法。模型原文作为不可信文本存储，不执行、不记入日志，不通过上传接口返回。固定图片的两个 GET 接口仍然只返回文本，不保存题目。

## 请求边界

只使用回环监听及 `--no-proxy-headers`。Host 必须是实际监听端口上的 `127.0.0.1`、`localhost`、`ark-vision.localhost` 或 `[::1]`。所有 `/multi/*`、`/upload`、`/upload/*`、`/notebook/*` 和 `/question/*` 接口均须携带 `X-Xiaoxiao-Request: 1`。POST 和 DELETE 必须带同源 Origin，GET 可省略，提供时须与协议、主机和端口完全一致。Sec-Fetch-Site 如存在必须为 same-origin。Referer 如存在须同源。不开 CORS，不支持跨站预检，不使用 Cookie 或会话。前端不携带凭据、不跟随重定向、不自动重发。以上措施限制浏览器跨站访问，无法防范能直接访问本机服务或文件的恶意进程。

| 请求 | 输入 | 成功响应 |
| --- | --- | --- |
| POST `/upload` | multipart/form-data，唯一文件字段 `image`，文本字段 `type` 为 `single`（错题截图）或 `multi`（多题截图）。仅旧客户端省略时默认 `single`。单帧 JPEG 或 PNG，最多 16 MiB、2400 万像素，含表单开销总限 16 MiB + 64 KiB | 201 JSON，正整数 `question_id` 和 UTC 秒级 `create_time`（以 Z 结尾） |
| GET `/upload/query` | 无业务参数 | 200 multipart/form-data，文本 `items` 是 JSON 数组，每项含上述两字段、数字 `status`、`type` 和 `image`，对应名为 `image_<编号>` 的文件分段。空库为 `[]` |
| GET `/upload/query?status_only=1` | 仅指定此参数 | 200 JSON 数组，每项只有 `question_id`、数字 `status` 和 `type`，不含图片 |
| POST `/upload/identify?id=123` | 单个真实题卡编号，无请求体 | JSON 包含 `question_id` 和 `status`。识别中返回 202、状态 1，完成返回 200、状态 2。多题截图返回 409，状态不变 |
| DELETE `/upload/delete?id=123` | 单个真实题卡编号，无请求体 | 204 空响应，可删除识别中的题卡 |
| GET `/multi/query?id=123` | 唯一多题原图编号，空请求体 | 200 JSON，phase、version、quality、questions。每项增加 origin_id、attempt、status、removed、revision 和 selected。按原始位置返回全部项，已移除项只用于撤销。无原图或非 multi 返回 404 |
| GET `/multi/image?id=123` | 同上 | 200 原图 JPEG 或 PNG 字节 |
| POST `/multi/identify?id=123` | 同上，另传 `If-Match: "0"`（取刚读到的 version） | 200 最新分题快照。正在处理、已有结果或旧版本返回 409。无题返回 422，模型结构异常返回 502 |
| POST `/multi/visibility?id=123` | JSON，version 快照版本、position 原始位置、revision 题目修订、attempt 提交次数、removed 目标移除状态、selected 勾选和 regions 题框。撤销沿用移除时保存的勾选与题框 | 200 该题最新移除记录。快照缺失 404，过期、重复、识别中或已入库 409，参数不合法 422 |
| POST `/multi/confirm?id=123` | multipart/form-data，image 为预览裁图，item 为含 version、position、revision、attempt、regions 的 JSON 文本 | 200 JSON，position、origin_id、status=2。无对应题目返回 404，过期或重复提交返回 409，题框或尺寸无效返回 422 |
| GET `/notebook/overview` | 无参数，无请求体 | `counts`、`subjects`（每组含 subject 和四个计数）、`recent`（最多三张题卡） |
| GET `/notebook/list` | 可选 `subject`、`keyword`、`tag`、`difficulty`、`review_status`、`sort`、`page`、`page_size` | `scope_total` 学科范围题数、`tags` 可选知识点、`counts` 页签计数、`total` 匹配总量、`items` 当前页 |
| DELETE `/notebook/delete?id=123` | 唯一题目主键 `t_question.id`，无请求体 | 204 空响应，同事务复位仍存在的对应原图状态 |
| POST `/notebook/review` | 无查询参数，JSON 仅含整数 `id`、`from_status`、`to_status` | `id`、生效前的 `from_status` 和生效后的 `to_status` |
| POST `/notebook/stem` | JSON 仅含 `id` 和非空白 `question_text`，必传 `If-Match` | `id` 与新 `content_version` |
| POST `/notebook/record` | JSON 仅含 `id` 和多行 `record_text`，允许空串 | `id` |
| POST `/notebook/animation` | JSON 仅含 `id`，必传 `If-Match` | `id`、`content_version`、`svg_animation`（已持久化的完整动画 SVG） |
| GET `/question/query?origin_id=123` | 唯一原图编号，无请求体 | 200 JSON，含 `id`、`origin_id`、`difficulty_stars`（1–5 或 null）、`svg`（静态 SVG 字符串或 null）和四项可编辑字符串，另含 `svg_animation`（有效动画 SVG 或 null）、`review_status`、`record_text`、`content_version`、`user_prompt`、`prompt_source` 和 `figure_version`。四项中的 NULL 返回空串 |
| GET `/question/query?origin_id=123&view=image` | 同上，显式指定图片 | 200 原始 JPEG / PNG，响应头 `X-Origin-Id` 对应原图编号。缺少原图返回 404 |
| POST `/question/regenerate` | 无查询参数，UTF-8 JSON 仅含整数 `origin_id` 和非纯空白字符串 `user_prompt`，上限 2 MiB。页面用 `If-Match` 传双引号包围的 `figure_version` | 200 JSON，含 `id`、`origin_id`、`svg`、`user_prompt`、`prompt_source` 和新 `figure_version` |
| POST `/question/save` | 无查询参数，UTF-8 JSON 对象，仅含正整数 `origin_id` 及 `tags`、`question_text`、`answer_text`、`analysis` 四个字符串 | 200 JSON，含题目 `id` 和 `origin_id` |
| GET `/picture/identifucation` | 无查询参数、无请求体 | 200 `text/plain; charset=utf-8`，原样返回模型输出 |
| GET `/picture/generate` | 仅一个必填字符串查询参数 `data`，无请求体 | 200 `text/plain; charset=utf-8`，包含 SVG 时仍为纯文本，不渲染或执行 |

### 错题本接口

计数包括 `total`、`pending`、`reviewing` 和 `mastered`。题卡返回 `id`、`origin_id`、`subject`、`review_status`、UTC `create_time`、完整 `question_text`、`tags` 数组、`difficulty_stars` 和安全的 `svg`，不含答案、解析、原图和模型原文。

列表按学科（省略或空串为跨科）、关键词（字面子串）、标签（中英文逗号分隔、去首尾空白后整项匹配）与 1–5 星难度过滤并统计，再选择复习状态。可选知识点按学科范围提供。排序支持 `latest`（默认）、`earliest`（时间和编号均升序）和 `difficulty`（难度降序，未知最后，同星按最新收录）。页码从 1 开始，页大小 1–60，默认 12。

复习请求仅接受最大 1024 字节的 UTF-8 JSON，题目主键为正整数，两个状态必须不同且均为上述三态。撤销对调成功回执的两个状态再提交。按主键与原状态条件更新，未找到题目返回 404，冲突返回 409 和当前 `review_status`。参数错误返回 400，过长返回 413，媒体类型错误返回 415，存储异常返回 500。

删除只接受唯一的十进制正整数 `id`（无前导零，最大 9223372036854775807）。按主键删除一行，再用实际删行返回的 `origin_id` 将对应 `t_original_question.status` 置为 0。原图已不存在时仍提交删除。保留原图字节、上传时间和其他题目，不调用上传删除或识别接口。以后主动重新识别会产生新题目 ID，旧删除和旧复习请求都无法命中新题。参数或正文错误返回 400，来源拒绝返回 403，缺题或重复删除返回 404，存储错误回滚并返回 500。

### 详情写入与讲解接口

三个 POST 均要求无查询参数的 UTF-8 JSON 和正整数题目主键。题干与记录请求体最多 2 MiB，讲解请求体最多 1024 字节。参数错误 400，缺题 404，超长 413，非 JSON 媒体类型 415。题干仅写 `question_text` 和 UTC `update_time`，记录仅写 `record_text`，缺题不插入。

`If-Match` 传双引号包裹的 `content_version`。版本由题号、题干、解析、答案、SVG 和讲解模板版本决定，与配图再生成的 `figure_version` 独立。版本冲突或同题正在生成返回 409，缺解析返回 422，无效讲解或上游失败 502，未配置 503，超时 504。

后端以 `t_question.id` 读取本题。命中有效动画直接返回，否则在事务外由 `PictureService.generate_animation` 使用 `video_system_prompt.py` 的系统提示词原文和以下 JSON 请求一次模型。尖括号表示数据列，按原值序列化，保留中文、换行、引号、公式及 SVG，NULL 对应 JSON null。不读取原始截图、错题记录或完整 context，不调用重绘。

```json
{"task":"请为上述题目制作 SVG 动画讲解。","data":{"questionText":"<question_text>","answerText":"<answer_text>","analysis":"<analysis>","figureSvg":"<svg>"}}
```

只接受 `<svg_animation>` 包裹的单个完整 SVG，限制图元、属性、动画目标、取值和时钟，保留字幕与 `metadata#narration` 的 `begin` 和 `text`。提交前在同一写事务内复核题号与版本，优先复用已有有效结果，仅写入 `svg_animation`，提交成功后返回。详情改题、审核保存或重新生图时，触发器 `invalidate_question_animation` 只在题干、答案、解析或静态图实际改变时清空动画，文本 NULL 与空串视为相同。改标签、复习状态、个人记录或单改绘图提示词不影响缓存。

前端在禁用脚本与外部资源的沙箱内加载 SVG，播放进度取自 SVG 时钟。旁白只提供起点，最后一步按前一段时长保留 4 至 6 秒，同时覆盖实际动画结束时间，最长 40 秒。模型讲解可能有误，请结合原题和标准答案判断。

### 审核接口

`origin_id` 对应上传卡的 `question_id`，是 1 至 9223372036854775807 的整数，GET 使用无前导零的十进制文本。前端只接受 JavaScript 安全整数。参数或字段缺失、重复、多余、类型不符均返回 400。保存仅接受 `application/json`（其他类型返回 415），请求体上限 2 MiB（超限返回 413）。题目不存在时查询和保存均返回 404，存储异常返回 500。所有响应禁止缓存。

`t_question.svg` 只存单个完整的 `<svg>…</svg>`。写入和审核读取共用 `safe_svg`，仅去除根元素外的空白，保留 viewBox、尺寸、虚线、折线、旋转文字和中文标注原文。模型说明和旧回执标签只在绘图入口处理。审核查询遇到非裸图、空白或不安全的内容返回 null，不改写历史记录。浏览器使用独立的 `image/svg+xml` Blob 和 `img` 加载，不将 SVG 源码注入页面，切题或离开时释放对象地址。

保存只按唯一的 `t_question.origin_id` 更新四项和 UTC `update_time`，不插入题目，不提交或改写 `svg`、`user_prompt` 和 `context`，保留原图、状态和难度。题干、答案或解析发生变化时同步清空动画。正文按原文写入，包括换行、反斜杠、美元符和 Markdown。主动清空保存为非 NULL 空串，读取不从旧识别结果回退。

### 重新生成配图

查询时，`prompt_source=recorded` 表示上次成功绘图时实际使用的完整提示词。旧题无记录时，先从识别原文提取 `question_text`，缺失再取已保存的题干，套用首次自动绘图模板，返回 `default` 并标注「根据题干生成的默认提示词」。两者均缺时返回 `empty` 和空串。默认值只在响应中提供，不替换题目正文，不返回完整 `context`。

确认后按 `origin_id` 读取题目及对应原图的字节和 MIME。复用绘图系统提示词，不再套用模板，用户提示词作为单条文本原样发送一次，保留中文、空白、换行、反斜杠和 LaTeX。调用在事务外执行。每个来源只允许一个在途请求，提交时再次核对双编号、原图字节、旧 SVG 和旧提示词，仅更新 `svg`、`user_prompt` 和 `update_time`。版本只关联题目、来源和实际配图记录，正文保存不会使它失效。API 允许省略 `If-Match`，此时以请求开始时的数据库快照为准。

题目或原图缺失返回 404，调用模型前停止。同题忙、页面版本过期或提交时绑定变化返回 409，无图或 SVG 不合规返回 422，存储失败返回 500，上游失败返回 502，缺少密钥返回 503，模型超时返回 504。失败不自动重试，客户端断开或超时不能撤销已经发出的请求。

### 按卡识别的可选配图

仅在主动调用 `POST /upload/identify` 且成功认领后，才从本次识别的 `context` 判断是否需要配图。`requires_image` 或 `has_figure` 的内容去除首尾空白后严格等于小写 `true`，且 `question_text` 非空时，先按编号确认题卡仍在识别中，再调用一次绘图模型。两个标签同时为真也只调用一次。绘图使用本次认领的 JPEG 或 PNG 原始字节和实际 MIME，题干保留图示、多行及 LaTeX，不发送整段识别输出。

首次配图和审核页重新生图都接受单个完整的 `<svg>…</svg>`，前面可有纯文字元素说明。旧三标签回执仍要求 `has_figure=true` 且只有一对 `figure_svg`，明确无图时不提取。两种格式均只允许基本静态图元、文字及内部箭头标记。拒绝多图、畸形 XML、DTD、处理指令、脚本、事件属性、外部引用和不支持的样式。检查过程不执行或重新序列化 SVG，不存储外围标签、图形说明或绘图响应全文。SVG 仍按不可信文本处理。

缺少有效题干、绘图失败、返回无图或 SVG 无效时保留识别成果，`svg` 为 NULL，只记录固定原因和适用的错误状态码，不自动重发。识别与绘图均在写事务外完成。原图删除后不会补插迟到结果，已发送的模型请求无法撤回。历史题目不会自动补图，查询和普通保存均不改写已有 SVG 或提示词。

### 独立模型接口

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

选图、拖放和粘贴只更新待传图。确认时同一份表单发送原图和类型。类型值区分大小写，不接受空值、重复字段或额外字段，表单不合法返回 422。上传查询按 `create_time DESC, question_id DESC LIMIT 6` 读取。成功和错误均使用 `Cache-Control: private, no-store`。错误返回 `detail`，来源拒绝 403，过大 413，格式不支持 415，内容或表单无效 422，存储故障 500。无旧路径别名或重定向。OpenAPI 可在进程内通过 `app.openapi()` 检查，未开放在线文档。

按卡操作仅接受单个十进制正整数 `id`（无前导零，最大 9223372036854775807），多余参数或非空请求体返回 400，记录不存在或重复删除返回 404。查询时间使用 UTC，页面按浏览器本地时区展示。

多题截图保持初始状态 0，题卡显示「多题识别」。单题识别在原子更新中限定 `type='single'`，多题编号无法认领，也不会触发模型。错题截图的状态规则如下。

- 0 对应「题目识别」，历史 NULL 视为 0。短事务用 UPDATE RETURNING 将目标状态改为 1 并取原图。已在识别或已完成时直接返回现状。
- 1 对应「识别中」。提交后按文件字节确定 JPEG 或 PNG，复用共享客户端与原试题提示词，事务外识别一次，再按需绘图至多一次。不同编号可并行，上传识别不会读取固定桌面文件。
- 2 对应「题目审核」。同一短事务内先按原编号限定状态 1 更新为 2，命中后插入题目，提交成功才返回完成。识别失败或写入回滚后按编号将 1 复位为 0，允许主动重试。原图已删除则丢弃迟到结果。缺少密钥返回 503，上游错误返回 502，超时返回 504。
- 页面在可见且有识别在途或回执待核对时查询轻量状态，编号顺序变化再加载完整清单。回执不明不重发，先核对，失败后允许主动重试。

## 开发与回归

在项目根目录安装依赖并运行测试。Playwright 需已安装 Chromium，可用 `PLAYWRIGHT_EXECUTABLE_PATH` 指定浏览器可执行文件。每个用例都启动独立回环子进程及临时库，使用合成图片。

```sh
(cd backend && uv sync --locked && uv run --locked ruff check . && uv run --locked ruff format --check . && uv run --locked pytest -q)
(cd frontend && npm ci --no-audit --no-fund && npm test)
git diff --check
```

开发时在两个终端分别运行以下命令。后端显式放行同一开发端口，Vite 只代理上传、分题、审核与错题本模块的精确路径并保留浏览器的 Host 和 Origin。用 `http://127.0.0.1:5173/` 打开。正式启动脚本会清除开发端口。

```sh
XINGYA_VISION_DIR="$(mktemp -d)" XINGYA_VITE_PORT=5173 backend/.venv/bin/python -m uvicorn app.main:app --app-dir backend --host 127.0.0.1 --port 8000 --no-access-log --no-proxy-headers
BACKEND_PORT=8000 XINGYA_VITE_PORT=5173 npm --prefix frontend run dev
```

- 后端检查实际路由、OpenAPI、旧路径无写入、访问限制、文件校验、并发与事务、六条排序和合成历史库重启兼容性。模型接口仅用模拟 SDK 和合成图片验证。
- 前端检查类型与生产构建、真实 dist 和 Vite、菜单及请求次数、三种输入、放大与焦点、回执与竞态、跨浏览器共享及大图释放。
- `docs/acceptance` 中的旧版识别记录、截图和校验和只用于追溯。
