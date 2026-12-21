#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""解析 CRAC 2025 版 A/C 类题库 PDF 文本 -> 结构化 JSON。
复用 B 类 parse_bank.py 的标记规则：[J]/[P]/[I]/[Q]/[T]/[A]-[D]。
来源: CRAC 官网 https://www.crac.org.cn/?p=1287 附件 A类题库.pdf / C类题库.pdf
"""
import re, json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WORK = ROOT / ".work"
if not WORK.exists():
    WORK.mkdir(parents=True)
EXPECT = {"A": 683, "C": 1282}   # 官方公布题库总量，用于交叉核对

# 从仓库自带 PDF 提取文本，不依赖本机绝对路径（需 pip install pymupdf）
import pymupdf

def parse(cat):
    doc = pymupdf.open(ROOT / "source-pdf" / f"{cat}类题库2025.pdf")
    raw = "\n".join(f"<!-- Page {i+1} -->\n\n" + p.get_text() for i, p in enumerate(doc))
    (WORK / f"content_{cat}.md").write_text(raw, encoding="utf-8")
    raw = re.sub(r"<!--\s*Page\s*\d+\s*-->", " ", raw)
    raw = raw.replace("\\[", "[").replace("\\]", "]")
    flat = re.sub(r"\s+", " ", raw).strip()

    blocks = re.split(r"(?=\[J\])", flat)
    blocks = [b for b in blocks if b.strip().startswith("[J]")]

    qid_re = re.compile(r"\[I\]([A-Z]+\d*-\d+)")
    chap_re = re.compile(r"\[P\]([\d.]+)")
    q_re = re.compile(r"\[Q\](.*?)(?=\[T\])", re.S)
    ans_re = re.compile(r"\[T\]([A-D]+)")
    f_re = re.compile(r"\s*\[F\]\s*([A-Za-z0-9_]+\.jpg)\s*", re.I)

    def strip_f(s):
        # [F] 是配图文件名，与标记所在字段无关，统一抽到 image
        m = f_re.search(s)
        return (m.group(1) if m else None), f_re.sub('', s).strip()

    questions, bad = [], []
    for b in blocks:
        mi, mq, mt = qid_re.search(b), q_re.search(b), ans_re.search(b)
        if not (mi and mq and mt):
            bad.append(("缺字段", b[:120]))
            continue
        mchap = chap_re.search(b)
        oa = re.search(r"\[A\](.*?)(?=\[B\])", b, re.S)
        ob = re.search(r"\[B\](.*?)(?=\[C\])", b, re.S)
        oc = re.search(r"\[C\](.*?)(?=\[D\])", b, re.S)
        od = re.search(r"\[D\](.*)$", b, re.S)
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
            bad.append(("缺选项", b[:120]))
            continue
        answer = mt.group(1)
        q = {
            "id": mi.group(1),
            "chapter": mchap.group(1) if mchap else "",
            "type": "多选" if len(answer) > 1 else "单选",
            "question": stem,
            "options": opts,
            "answer": answer,
        }
        if image:
            q["image"] = image
        questions.append(q)

    ids = [q["id"] for q in questions]
    dups = len(ids) - len(set(ids))
    single = sum(1 for q in questions if q["type"] == "单选")
    multi = len(questions) - single
    print(f"[{cat}] 题目块 {len(blocks)} | 成功 {len(questions)} | 单选 {single} | 多选 {multi} | 失败 {len(bad)} | 重复ID {dups}")
    for tag, frag in bad[:5]:
        print(f"   BAD({tag}): {frag}")
    out = WORK / f"questions_{cat}.json"
    with open(out, "w", encoding="utf-8") as f:
        json.dump(questions, f, ensure_ascii=False, indent=1)
    print(f"   已写入 {out} | 官方期望 {EXPECT[cat]} | 差值 {len(questions)-EXPECT[cat]:+d}")
    return questions

if __name__ == "__main__":
    for cat in ("A", "C"):
        parse(cat)
