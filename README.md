# 业余无线电操作证书备考工作台

一个纯静态 + Cloudflare D1 的刷题网站，支持 A / B / C 三类题库切换。

线上地址：`https://ham.macin.org`

## 目录结构

| 目录 | 用途 | 改动是否触发部署 |
| - | - | - |
| `deploy/` | **Cloudflare Pages 发布目录**，7 个文件 + `img/`（53 张题目配图） | ✅ 是 |
| `docs/` | 需求 / 设计 / 技术 / 验收 / 部署文档 | ❌ 否 |
| `tools/` | 题库解析脚本（PDF → JSON） | ❌ 否 |
| `source-pdf/` | CRAC 官方题库 PDF 原件 | ❌ 否 |

`deploy/` 里的文件：
- `index.html` — 单页应用（题库选择器、刷题器、模考、错题本、打卡、数据管理）
- `banks.js` — 题库元数据（题量、规格、是否可用）。**加新题库必须先改这里**
- `bank-a.js` / `bank-b.js` / `bank-c.js` — 三套题库数据
- `explanations-b.js` — B 类 1143 题逐题讲解（来源 WTFPL 开源数据，按题号对齐）
- `img/` — 53 张题库附图（`LKxxxx.jpg`），由题目的 `image` 字段引用
- `_worker.js` — Pages Advanced Mode Worker（API + D1 读写 + 口令校验）

## 题库来源与规格

题库来自 CRAC 官网 2025 年版（2025-10-01 启用），PDF 原件在 `source-pdf/`。

| 类别 | 题库量 | 单选 | 多选 | 试卷 | 时长 | 合格线 |
| - | - | - | - | - | - | - |
| A | 683 | 547 | 136 | 40（32+8） | 40min | 30 |
| B | 1143 | 947 | 196 | 60（45+15） | 60min | 45 |
| C | 1282 | 1072 | 210 | 90（70+20） | 90min | 70 |

## 版本迭代规范

采用语义化版本 `MAJOR.MINOR.PATCH`（见 `VERSION`）：

- **PATCH**（1.2.0 → 1.2.1）：修 bug、改文案、纠错题，不影响数据结构
- **MINOR**（1.2.0 → 1.3.0）：加题库、加功能，向后兼容
- **MAJOR**（1.2.0 → 2.0.0）：数据结构变更、D1 表结构变更、不兼容改动

每次发布必须做三件事：

1. 更新 `VERSION`
2. 在 `CHANGELOG.md` 顶部加一节（版本号 + 日期 + 变更项）
3. `git commit -m "feat: 简短说明"` 后 `git tag vX.Y.Z`

commit message 前缀约定：`feat:` 新功能 / `fix:` 修复 / `docs:` 文档 / `chore:` 杂项 / `data:` 题库数据。

## 常见改动流程

### 修正一道错题

1. 改 `deploy/bank-x.js` 里对应题目的 `answer` 字段
2. 更新 `VERSION` 的 PATCH 位 + `CHANGELOG.md`
3. commit + push → Cloudflare 自动部署（约 1 分钟）

### 新增一套题库

1. 把官方 PDF 放进 `source-pdf/`
2. 用 `tools/parse_bank_ac.py` 解析成 JSON
3. 生成 `deploy/bank-x.js`（字段格式见现有文件）
4. 在 `deploy/index.html` 加一行 `<script src="bank-x.js"></script>`
5. 在 `deploy/banks.js` 加元数据（含 `exam` 规格）
6. 在 `deploy/_worker.js` 的 `checkBank()` 白名单加新字母
7. 更新 `VERSION` MINOR 位 + `CHANGELOG.md`
8. commit + push

> ⚠️ 第 6 步最容易漏——漏了会导致新题库的同步被 1003 拒绝。

### 改文档

直接改 `docs/`，commit + push。已配置 Ignored build paths，文档提交**不会**触发网站重新部署。

## 部署说明

见 `docs/08-Git自动部署说明.md`。要点：

- Cloudflare Pages 项目连 GitHub 仓库 `ham-exam`
- Build command 留空，Build output directory 填 `deploy`
- 需重新绑定 D1 数据库 `ham-exam-db`、重设 Secret `ACCESS_CODE`
- 自定义域名 `ham.macin.org` 从旧项目迁到新项目

## 免责声明

题库原文与标准答案以 CRAC 官方最新版为准。本项目仅用于个人复习与进度管理，不提供押题或答案传递。
