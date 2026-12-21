#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""解析 CRAC 2025 版 B 类题库 PDF 提取文本 -> 结构化 JSON。
来源: 四川省无线电协会官方镜像 B类题库2025.pdf (2026-02-26)
"""
import re, json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WORK = ROOT / ".work"
if not WORK.exists():
    WORK.mkdir(parents=True)

# 从仓库自带 PDF 提取文本，不依赖本机绝对路径（需 pip install pymupdf）
import pymupdf
_doc = pymupdf.open(ROOT / "source-pdf" / "B类题库2025.pdf")
raw = "\n".join(f"<!-- Page {i+1} -->\n\n" + p.get_text() for i, p in enumerate(_doc))
(WORK / "content_B.md").write_text(raw, encoding="utf-8")
OUT = WORK / "questions_B.json"
# 去掉页标记，合并所有换行为空格（题目可能跨页）
raw = re.sub(r"<!--\s*Page\s*\d+\s*-->", " ", raw)
raw = raw.replace("\\[", "[").replace("\\]", "]")
flat = re.sub(r"\s+", " ", raw).strip()

# 按 [J] 分割题目块
blocks = re.split(r"(?=\[J\])", flat)
blocks = [b for b in blocks if b.strip().startswith("[J]")]

qid_re = re.compile(r"\[I\]([A-Z]+\d*-\d+)")
chap_re = re.compile(r"\[P\]([\d.]+)")
q_re = re.compile(r"\[Q\](.*?)(?=\[T\])")
ans_re = re.compile(r"\[T\]([A-D]+)")
f_re = re.compile(r"\s*\[F\]\s*([A-Za-z0-9_]+\.jpg)\s*", re.I)

def strip_f(s):
    # [F] 是配图文件名，与标记所在字段无关，统一抽到 image
    m = f_re.search(s)
    return (m.group(1) if m else None), f_re.sub('', s).strip()

def extract_opt(block, cur, nxt):
    m = re.search(r"\[%s\](.*?)(?=%s)" % (cur, nxt), block)
    return m.group(1).strip() if m else None

questions = []
bad = []
for b in blocks:
    mi = qid_re.search(b)
    mq = q_re.search(b)
    mt = ans_re.search(b)
    if not (mi and mq and mt):
        bad.append(b[:160])
        continue
    iid = mi.group(1)
    chap = (chap_re.search(b).group(1) if chap_re.search(b) else "")
    opts = {}
    for c, nxt in (("A", "\\[B\\]|\\[B\\]"), ("B", "\\[C\\]|\\[C\\]"), ("C", "\\[D\\]|\\[D\\]")):
        pass
    # 用真实字符匹配
    oa = re.search(r"\[A\](.*?)(?=\[B\])", b)
    ob = re.search(r"\[B\](.*?)(?=\[C\])", b)
    oc = re.search(r"\[C\](.*?)(?=\[D\])", b)
    od = re.search(r"\[D\](.*)$", b)
    opts = {
        "A": oa.group(1).strip() if oa else "",
        "B": ob.group(1).strip() if ob else "",
        "C": oc.group(1).strip() if oc else "",
        "D": od.group(1).strip() if od else "",
    }
    image, stem = strip_f(mq.group(1).strip())
    for k in opts:
        oimg, opts[k] = strip_f(opts[k])
        image = image or oimg
    if not all(opts.values()):
        bad.append("缺选项: " + b[:160])
        continue
    answer = mt.group(1)
    qtype = "多选" if len(answer) > 1 else "单选"
    q = {
        "id": iid,
        "chapter": chap,
        "type": qtype,
        "question": stem,
        "options": opts,
        "answer": answer,
    }
    if image:
        q["image"] = image
    questions.append(q)

print("题目块总数:", len(blocks))
print("成功解析:", len(questions))
print("单选:", sum(1 for q in questions if q["type"] == "单选"))
print("多选:", sum(1 for q in questions if q["type"] == "多选"))
print("解析失败:", len(bad))
for x in bad[:10]:
    print("  BAD:", x)

# 唯一 id 检查
ids = [q["id"] for q in questions]
dups = len(ids) - len(set(ids))
print("重复编号:", dups)

with open(OUT, "w", encoding="utf-8") as f:
    json.dump(questions, f, ensure_ascii=False, indent=1)
print("已写入:", OUT)
