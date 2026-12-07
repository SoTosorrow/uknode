# uknode

个人项目图编辑器。Cloudflare 迁移分支的第一轮开放普通画布，项目、节点、连线、分组与坐标保存到 D1。包含 AI 视频业务和本机素材目录的发布版本见 [v0.11.0](https://github.com/SoTosorrow/uknode/tree/v0.11.0)。

## 本地运行

使用 Node.js 24，在项目根目录运行：

```sh
npm ci
npm run dev
```

打开 Wrangler 输出的本地地址（默认 `http://127.0.0.1:8787`）。开发命令依次应用本地 D1 迁移、构建前端并启动 Worker。前端与 API 同源。本地 D1 状态存入 `.wrangler/state/`，首次运行会得到一个空项目库。修改前端时可另开终端运行 `npm run dev:assets -- --watch`。

## 数据库与保存

Drizzle 的表定义在 `src/storage/schema.ts` 和各业务的 `schema.ts`。修改定义后运行 `npm run db:generate -- --name=名称`，检查生成的 `migrations-d1/` SQL，然后用 `npm run db:migrate` 更新本地 D1。该目录从 v0.11.0 的表结构建立新库基线。

普通画布的节点和连线规则沿用原协议。客户端合并编辑，按批提交。D1 在一个事务中检查修订号与对象的项目归属，写入图变更并记录回执。响应丢失时重试同一批次可以取回原回执。外键负责删除节点后的关联清理。读整图也使用一次 D1 batch，数据与修订号来自同一快照。

- `src/worker/` 提供 Worker HTTP 入口与 D1 调用。
- `src/storage/graph-sql.ts` 生成节点、连线、布局和节点组的增量写入语句。
- `migrations-d1/0001_batch_guard.sql` 定义事务开头执行的归属和修订号检查。
- `src/runtime/client/` 提供前端会话状态、撤销重做及自动保存。

## 验证

```sh
npm test
npm run build
```

测试包含真实 Wrangler 本地 D1 的并发提交、丢失回执后的重试、事务回滚和大组移动。另有 SQLite 测试夹具覆盖既有会话、v0.11 数据迁移和待迁业务。生产构建检查 TypeScript，生成 Vite 静态资源并执行 Worker 打包 dry run。

## 云端资源与 OpenAI 密钥

正式部署时，将 `wrangler.jsonc` 的 `DB` 绑定到目标 D1 数据库，并为正式入口配置 Cloudflare Access。当前配置关闭默认的 workers.dev 地址和版本预览地址。本轮仅用本地模拟数据验证。

AI 业务接入时，在 Cloudflare 的 Worker 设置中新增名为 `OPENAI_API_KEY` 的 **Secret**，或在对应 Worker 项目下执行：

```sh
npx wrangler secret put OPENAI_API_KEY
```

按提示输入密钥，Worker 通过 `env.OPENAI_API_KEY` 取用。使用命名环境时给命令加 `--env <环境名>`。本地开发密钥可放在被 Git 忽略的 `.dev.vars`。普通画布无需配置密钥。[Cloudflare Worker Secrets](https://developers.cloudflare.com/workers/configuration/secrets/)

后续业务、素材和真实数据切换见 [Cloudflare 改造清单](cloudflare-migration.md)。
