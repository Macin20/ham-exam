# Git 自动部署说明（Cloudflare Pages）

> 目标：push 到 GitHub → Cloudflare 自动部署，不用再手动拖文件夹。
> 前提：当前 `ham-exam` 是 Direct Upload 项目，Cloudflare 官方明确**不能切换为 Git 集成**，必须新建项目。旧项目先保留作为回滚，确认新项目稳定后再处理。

---

## 一、一次性准备工作（我做好的部分）

仓库已包含：
- `deploy/` — 6 个发布文件（index.html / banks.js / bank-a.js / bank-b.js / bank-c.js / _worker.js）
- `docs/` — 01~08 文档
- `tools/` — 题库解析脚本
- `source-pdf/` — CRAC 官方 PDF 原件
- `README.md` / `CHANGELOG.md` / `VERSION` / `.gitignore`

---

## 二、你需要做的一次性授权

在终端执行（会打开浏览器让你登录 GitHub）：

```bash
gh auth login
```

选择：`GitHub.com` → `HTTPS` → `Login with a web browser` → 按提示输入一次性验证码。

登录成功后告诉我，我接着执行：创建仓库 + 首次 push + 打 tag。

---

## 三、创建 Git 集成 Pages 项目（网页操作）

> 域名 `ham.macin.org` 目前绑在旧项目上。**新项目先用 `ham-exam-git.pages.dev` 验证，全部通过后再切换域名**，避免中断。

1. 打开 Cloudflare Dashboard → **Workers & Pages** → **Create** → **Pages** → **Connect to Git**
2. 授权 Cloudflare 访问 GitHub（选仓库 `ham-exam`）
3. 配置构建：
   - **Project name**：`ham-exam-git`（新项目名，不与旧的冲突）
   - **Production branch**：`main`
   - **Build command**：**留空**（本项目无构建步骤）
   - **Build output directory**：`deploy`
   - **Root directory**：留空
4. **Environment variables**：先不填，部署完再设 Secret
5. 点 **Save and Deploy**，等首次部署完成

### 配置 Ignored build paths（避免文档提交触发部署）

新项目 → **Settings** → **Builds & deployments** → **Build configuration** → **Ignored build paths** → 添加：

```
docs/**
tools/**
source-pdf/**
README.md
CHANGELOG.md
VERSION
```

这样只有 `deploy/` 里的文件变化才触发重新部署。

---

## 四、绑定 D1 和 Secret

新项目 → **Settings** → **Bindings**：

1. **Add binding** → **D1 database**
   - Variable name：`DB`（必须大写，与代码一致）
   - D1 database：选 `ham-exam-db`（复用旧库，数据不丢）
2. **Settings** → **Variables and Secrets** → **Add secret**
   - Variable name：`ACCESS_CODE`
   - Value：填你现在用的口令（与旧项目一致）

> 绑定和 Secret 改完后，需要**重新部署一次**才生效：Deployments → 选最新一次 → **Retry deployment**。

---

## 五、验证新项目（用 pages.dev 域名）

打开 `https://ham-exam-git.pages.dev`：

1. 口令门禁能进
2. 题库选择器有 A / B / C 三项，都能刷题
3. `/api/health` 返回 `{"ok":true,"data":{"status":"ok","service":"hamexam",...}}`
4. 随便答几题、打个卡，刷新后数据还在（验证 D1 绑定生效）
5. 手机打开同一个地址，用同一口令登录，进度能同步（验证跨设备）

---

## 六、切换自定义域名（最后一步）

验证全部通过后：

1. 旧项目 `ham-exam` → **Settings** → **Domains** → 找到 `ham.macin.org` → **Remove**
2. 新项目 `ham-exam-git` → **Settings** → **Domains** → **Add custom domain** → 填 `ham.macin.org`
3. Cloudflare 会自动配置 DNS（如果提示 CNAME 记录，按提示添加）
4. 等证书签发（通常几分钟），打开 `https://ham.macin.org` 验证

> ⚠️ 切换期间会有短暂空窗（DNS 生效 + 证书签发）。建议在没人刷题的时段操作。

---

## 七、日常更新流程（这才是以后的常态）

```bash
# 1. 改文件（比如修一道错题）
#    编辑 deploy/bank-b.js

# 2. 更新版本
echo "1.3.1" > VERSION
#    在 CHANGELOG.md 顶部加一节

# 3. 提交并推送
git add .
git commit -m "fix: 修正 B 库某题答案"
git tag v1.3.1
git push && git push --tags
```

push 后 Cloudflare 自动部署，约 1 分钟。到 `ham-exam-git.pages.dev` 或 `ham.macin.org` 验证。

---

## 八、回滚

如果新版本出问题：

1. Cloudflare → 项目 → **Deployments** → 找到上一个正常的部署 → **Promote to Production**
2. 或者本地 `git revert <commit>` 后 push

旧 Direct Upload 项目 `ham-exam` 在确认新项目稳定前**不要删除**，它是最后一道保险。

---

## 九、注意事项

- `_worker.js` 在 Git 集成下走 Pages Advanced Mode，官方支持，但必须放在 `deploy/` 输出目录里
- `ACCESS_CODE` 是 Secret，**不进 Git**（代码里读 `env.ACCESS_CODE`）
- D1 数据库 `ham-exam-db` 可被两个项目同时绑定，切域名期间两边都能读写同一份数据
- 表结构没变（6 张表含 `bank_id`），切项目**不用重建数据库**
