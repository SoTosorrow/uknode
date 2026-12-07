# uknode

个人项目图编辑器，包含通用画布与 AI 画布。一个 Cloudflare Worker 提供页面和同源 API，D1 保存图与业务数据，私有 R2 保存原始素材，Cloudflare Images 按需生成缩略图。

## 本地运行

使用 Node.js 24，在项目根目录运行

```sh
npm ci
npm run dev
```

打开 Wrangler 输出的地址，默认为 `http://127.0.0.1:8787`。首次运行会建立空的本地 D1 和 R2，状态保存在 `.wrangler/state/`。修改前端时，可另开终端运行 `npm run dev:assets -- --watch`。

图片生成使用服务端密钥 `OPENAI_PLATFORM_API_KEY`。本地可以把它写在被 Git 忽略的 `.dev.vars`，正式部署时存入目标 Worker 的 Secret。通用画布、文件上传和图片历史都可以独立使用。

## 数据和代码

- `src/worker/` 提供 HTTP 入口和 D1 事务。编辑器分批自动保存，图、布局、业务数据、修订号和回执一起提交。服务重试同一批次时返回已记录的回执。
- `src/storage/schema.ts` 和各业务的 `schema.ts` 保存 Drizzle 表定义。修改后运行 `npm run db:generate -- --name=名称`，检查 `migrations-d1/` 中生成的 SQL，再运行 `npm run db:migrate`。
- `src/ext/ai-video/` 包含 AI 画布及其服务端业务代码。R2 路径以 `ai-canvas/assets/` 开头，导出的 JSON 使用 `assets/<文件名>`。在配置节点的详情中可按导出文件名下载引用原图。
- `src/integrations/openai/` 包含业务共用的 OpenAI 生图调用。Worker 将浏览器提交的提示词和选定的原图发送给 OpenAI。

## 验证和部署

```sh
npm test
npm run build
```

构建会执行 TypeScript 检查、打包前端，并试打包 Worker。测试覆盖并发保存、事务回滚、图片去重、业务数据及旧库导入。账户资源配置、Access、密钥、迁移命令和回切步骤见 [Cloudflare 部署与迁移](cloudflare-migration.md)。本地 SQLite 运行版见 [v0.11.0](https://github.com/SoTosorrow/uknode/tree/v0.11.0)。
