# 后端代码结构

1. 同一个前端页面的后端交互放在后端的同一个module中。
xxxx_module/                  # 对应一个前端页面
├── xxxx_router.py            # 接口层：路由 + 入参校验
├── xxxx_service.py           # 业务层：编排、事务、异常
├── xxxx_dao.py               # 数据访问层：SQL / ORM
└── xxxx_model.py             # 实体（多模块共用时挪到 model/）


2. 每次后端代码改动都需要在文档 https://bytedance.larkoffice.com/wiki/I28dwHOyCiJEdDkwONCcJMrUn3t 记录,结构如下
├── module/                # 对应同一个前端页面
│   ├── xxxx_router
│   │   └── function_name
│   ├── xxxx_service
│   │   └── function_name
│   ├── xxxx_dao.py
│   │   └── function_name
│   └── 数据表
│       └── 表名
│           └── 字段
function_name 文档中登记要求如下
1. funtion_name 使用h4 斜体 加粗
2. 使用引用块 标记 方法位置。
3. 将方法作用，输入，输出 放在代码块中，”作用，输入，输出”加粗，后面加上: 然后是对应的内容。

# 规则要求
1. 每次修改后将代码合并到master分支，并推送到远程仓库。
2. 每个方法加上对应的方法够能说明。

# 异常处理

同一方法内尽量使用一组 `try/except/finally`，避免多个并列或嵌套的 `try`。按异常类型精准处理，在 `finally` 中或通过上下文管理器释放资源。

