# Cloudflare 部署与 v0.11 数据迁移

应用使用一个 Worker。静态前端绑定为 `ASSETS`，D1 图库为 `DB`，私有 R2 素材桶为 `MEDIA`，缩略图转换为 `IMAGES`。Wrangler 本地运行也使用这四项绑定。v0.11 的 SQLite 文件只用于导入或恢复旧版。[Worker 静态资源](https://developers.cloudflare.com/workers/static-assets/) · [D1](https://developers.cloudflare.com/d1/) · [Images binding](https://developers.cloudflare.com/images/transform-images/bindings/)

## 准备账户

1. 在目标账户启用 Workers、D1、R2 和 Images transformations，确认账户的转换额度。使用 `npx wrangler login`，或在执行机器的环境中配置有相应权限的 `CLOUDFLARE_API_TOKEN` 和 `CLOUDFLARE_ACCOUNT_ID`。用 `npx wrangler whoami` 确认目标账户。
2. 为正式域名创建 Cloudflare Access 的 Self-hosted 应用。覆盖整个主机，包括 `/api/*` 和静态文件，只允许本人邮箱登录。配置保留 `workers_dev: false` 和 `preview_urls: false`，R2 保持私有。[Access 应用](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/)
3. 创建 D1 和 R2。如果已有专用资源，核对资源名称并使用现有绑定。

```sh
npx wrangler d1 create uknode
npx wrangler r2 bucket create uknode-media
```

在 `wrangler.jsonc` 的 `DB` 绑定中填写创建结果的 `database_id`，核对 `MEDIA.bucket_name`。使用实际的域名添加 `routes`，每项形如 `{ "pattern": "canvas.example.com", "custom_domain": true }`。仓库不预设域名或账户 ID。

## 演练和导入

停止旧版写入，保存完整的 `data/` 目录副本，包含 `uknode.sqlite`、仍存在的 SQLite WAL 文件和 `ai-canvas/assets/`。导入命令的 `--source` 指向该副本。命令使用 SQLite 在线备份 API 生成临时快照，可以读取已提交到 WAL 的数据。旧素材路径 `ext/ai-video/assets/` 也会被读取。

先在本地隔离目录演练。下列两条命令的 `--persist-to` 要相同。

```sh
npx wrangler d1 migrations apply DB --local --persist-to .wrangler/rehearsal
npm run import:v011 -- --source /path/to/backup/data --local --persist-to .wrangler/rehearsal
```

导入命令先检查当前与历史图片是否齐全，然后逐文件校验 R2 的 SHA-256，并核对目标 D1 已有记录。文件按原名写入，数据库按外键顺序分批导入，结束时逐行比较九张表和记录数量。相同备份可以重跑。目标中若有其他数据、不同内容的同名素材，或备份有缺失图片，命令会报告具体记录。已写入的匹配记录可在下次继续使用。迁入期间请保持目标停止写入。

本地演练通过后，初始化正式 D1，并导入同一份备份。首次从空项目库开始时，只需应用 D1 迁移。

```sh
npx wrangler d1 migrations apply DB --remote
npm run import:v011 -- --source /path/to/backup/data --remote
```

远程导入使用 Wrangler 的临时远程绑定会话，需要该账号的 Worker 开发会话权限及目标 D1、R2 的读写权限。记录导入输出中的各表行数和素材数。

## 发布、密钥和切换

在 Access 已覆盖目标域名、数据库和素材准备好后运行

```sh
npm run deploy
npx wrangler secret put OPENAI_PLATFORM_API_KEY
```

按提示输入 OpenAI 平台密钥，或在 Worker 的 **Settings → Variables and Secrets** 中以 Secret 类型保存同名值。仅 Worker 服务端通过 `env.OPENAI_PLATFORM_API_KEY` 读取它。[Worker Secrets](https://developers.cloudflare.com/workers/configuration/secrets/)

用未登录的浏览器访问首页、项目 API 和一张原图，确认三者都要求 Access 登录。使用获准邮箱登录后，核对项目修订号、分组、AI 图片历史、预览及 JSON 引用；在测试项目编辑并刷新，确认自动保存。生图与参考图编辑需要正式 Secret 与可用的模型额度。

保留停写时的原备份和 v0.11.0 标签。若正式入口尚未产生新编辑，可恢复使用旧版及该备份。若已在云端编辑，回切前先停写、用 `wrangler d1 export DB --remote --output <文件>` 导出云端数据库，并备份 R2 中新增的原图，再核对新增记录。[D1 导出](https://developers.cloudflare.com/d1/best-practices/import-export-data/)
