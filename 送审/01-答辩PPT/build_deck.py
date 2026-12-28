# -*- coding: utf-8 -*-
"""Build the 编排器 pre-defense deck (16:9) with python-pptx.

Run:  python build_deck.py
Needs: python-pptx, Pillow (for image size probing only), screenshots in ../../04-验收材料/screenshots
Output: BPQ-预答辩.pptx (same folder)
"""
import os
import sys
from pptx import Presentation
from pptx.util import Inches, Pt, Emu
from pptx.dml.color import RGBColor
from pptx.enum.text import PP_ALIGN, MSO_ANCHOR
from pptx.enum.shapes import MSO_SHAPE

HERE = os.path.dirname(os.path.abspath(__file__))
SHOTS = os.path.normpath(os.path.join(HERE, "..", "04-验收材料", "screenshots"))
OUT = os.path.join(HERE, "BPQ-预答辩.pptx")

FONT = "Microsoft YaHei"
INK = RGBColor(0x0B, 0x12, 0x20)
BODY = RGBColor(0x34, 0x40, 0x54)
MUTED = RGBColor(0x66, 0x70, 0x85)
FAINT = RGBColor(0x98, 0xA2, 0xB3)
LINE = RGBColor(0xE4, 0xE7, 0xEC)
SOFT = RGBColor(0xF7, 0xF9, 0xFC)
WHITE = RGBColor(0xFF, 0xFF, 0xFF)
BLUE = RGBColor(0x25, 0x63, 0xEB)
BLUE_D = RGBColor(0x1E, 0x40, 0xAF)
BLUEBG = RGBColor(0xEE, 0xF4, 0xFF)
GREEN = RGBColor(0x06, 0x76, 0x47)
GREENBG = RGBColor(0xEC, 0xFD, 0xF3)
AMBER = RGBColor(0xB5, 0x47, 0x08)
AMBERBG = RGBColor(0xFF, 0xFA, 0xEB)
RED = RGBColor(0xB4, 0x23, 0x18)
REDBG = RGBColor(0xFE, 0xF3, 0xF2)
PURPLE = RGBColor(0x59, 0x25, 0xDC)
PURPLEBG = RGBColor(0xF4, 0xF3, 0xFF)

SW, SH = 13.333, 7.5
ML = 0.62
CW = SW - 2 * ML

prs = Presentation()
prs.slide_width = Inches(SW)
prs.slide_height = Inches(SH)
BLANK = prs.slide_layouts[6]


def _set_font(run, size=14, bold=False, color=BODY, italic=False):
    f = run.font
    f.name = FONT
    f.size = Pt(size)
    f.bold = bold
    f.italic = italic
    f.color.rgb = color
    # east-asian font
    rPr = run._r.get_or_add_rPr()
    ea = rPr.find('{http://schemas.openxmlformats.org/drawingml/2006/main}ea')
    if ea is None:
        ea = rPr.makeelement('{http://schemas.openxmlformats.org/drawingml/2006/main}ea', {})
        rPr.append(ea)
    ea.set('typeface', FONT)


def box(slide, x, y, w, h, fill=None, line=None, lw=1.0, shape=MSO_SHAPE.ROUNDED_RECTANGLE, radius=0.08, shadow=False):
    sh = slide.shapes.add_shape(shape, Inches(x), Inches(y), Inches(w), Inches(h))
    if fill is None:
        sh.fill.background()
    else:
        sh.fill.solid()
        sh.fill.fore_color.rgb = fill
    if line is None:
        sh.line.fill.background()
    else:
        sh.line.color.rgb = line
        sh.line.width = Pt(lw)
    if shape == MSO_SHAPE.ROUNDED_RECTANGLE:
        try:
            sh.adjustments[0] = radius
        except Exception:
            pass
    sh.shadow.inherit = False
    tf = sh.text_frame
    tf.word_wrap = True
    tf.margin_left = tf.margin_right = Inches(0.08)
    tf.margin_top = tf.margin_bottom = Inches(0.04)
    return sh


def text(slide, x, y, w, h, paras, anchor=MSO_ANCHOR.TOP, margin=0.0):
    """paras: list of dicts {runs:[(txt, size, bold, color)] or text, align, space_after, level}"""
    tb = slide.shapes.add_textbox(Inches(x), Inches(y), Inches(w), Inches(h))
    tf = tb.text_frame
    tf.word_wrap = True
    tf.vertical_anchor = anchor
    tf.margin_left = tf.margin_right = Inches(margin)
    tf.margin_top = tf.margin_bottom = Inches(0)
    first = True
    for p in paras:
        para = tf.paragraphs[0] if first else tf.add_paragraph()
        first = False
        runs = p.get("runs") or [(p.get("text", ""), p.get("size", 14), p.get("bold", False), p.get("color", BODY))]
        for (txt, size, bold, color) in runs:
            r = para.add_run()
            r.text = txt
            _set_font(r, size, bold, color)
        para.alignment = p.get("align", PP_ALIGN.LEFT)
        para.space_after = Pt(p.get("space_after", 4))
        para.line_spacing = p.get("line_spacing", 1.12)
    return tb


def shape_text(sh, paras, anchor=MSO_ANCHOR.MIDDLE, align=PP_ALIGN.CENTER):
    tf = sh.text_frame
    tf.vertical_anchor = anchor
    first = True
    for p in paras:
        para = tf.paragraphs[0] if first else tf.add_paragraph()
        first = False
        runs = p.get("runs") or [(p.get("text", ""), p.get("size", 13), p.get("bold", False), p.get("color", BODY))]
        for (txt, size, bold, color) in runs:
            r = para.add_run()
            r.text = txt
            _set_font(r, size, bold, color)
        para.alignment = p.get("align", align)
        para.space_after = Pt(p.get("space_after", 2))
    return sh


def header(slide, kicker, title, sub=None, n=None):
    box(slide, 0, 0, SW, 0.09, fill=BLUE, line=None, shape=MSO_SHAPE.RECTANGLE)
    text(slide, ML, 0.32, CW, 0.3, [dict(text=kicker, size=12, bold=True, color=BLUE)])
    # 中文标题按字宽自动缩号，保证单行不压副标题
    tsize = 27 if len(title) <= 28 else (24 if len(title) <= 33 else 21.5)
    text(slide, ML, 0.60, CW, 0.6, [dict(text=title, size=tsize, bold=True, color=INK)])
    if sub:
        text(slide, ML, 1.17, CW, 0.55, [dict(text=sub, size=12, color=MUTED)])
    if n is not None:
        text(slide, SW - 1.3, SH - 0.45, 0.9, 0.25, [dict(text=f"{n:02d}", size=11, bold=True, color=FAINT, align=PP_ALIGN.RIGHT)])
    text(slide, ML, SH - 0.45, 6.5, 0.25, [dict(text="编排器 · 需求工程 → 软件设计 → 工作流编排 · A4 组预答辩", size=10, color=FAINT)])


def new_slide():
    return prs.slides.add_slide(BLANK)


def table(slide, x, y, w, rows_data, col_w, row_h=0.36, header_row=True, font_size=11.5, head_size=11.5):
    nrows, ncols = len(rows_data), len(rows_data[0])
    shp = slide.shapes.add_table(nrows, ncols, Inches(x), Inches(y), Inches(w), Inches(row_h * nrows))
    tbl = shp.table
    for ci, cw in enumerate(col_w):
        tbl.columns[ci].width = Inches(cw)
    for ri, row in enumerate(rows_data):
        tbl.rows[ri].height = Inches(row_h)
        for ci, val in enumerate(row):
            cell = tbl.cell(ri, ci)
            cell.margin_left = cell.margin_right = Inches(0.07)
            cell.margin_top = cell.margin_bottom = Inches(0.03)
            cell.vertical_anchor = MSO_ANCHOR.MIDDLE
            tf = cell.text_frame
            tf.word_wrap = True
            p = tf.paragraphs[0]
            r = p.add_run()
            r.text = str(val)
            if header_row and ri == 0:
                _set_font(r, head_size, True, WHITE)
                cell.fill.solid(); cell.fill.fore_color.rgb = BLUE_D
            else:
                _set_font(r, font_size, False, BODY)
                cell.fill.solid(); cell.fill.fore_color.rgb = WHITE if ri % 2 else SOFT
    return tbl


# ---------------------------------------------------------------------------
# 01 Cover
# ---------------------------------------------------------------------------
s = new_slide()
box(s, 0, 0, SW, SH, fill=RGBColor(0x0B, 0x1B, 0x3A), line=None, shape=MSO_SHAPE.RECTANGLE)
box(s, 8.6, -1.2, 6.0, 6.0, fill=RGBColor(0x1D, 0x4E, 0xD8), line=None, shape=MSO_SHAPE.OVAL)
box(s, 10.4, 3.2, 4.6, 4.6, fill=RGBColor(0x25, 0x63, 0xEB), line=None, shape=MSO_SHAPE.OVAL)
box(s, 0.9, 1.55, 0.12, 1.6, fill=RGBColor(0x60, 0xA5, 0xFA), line=None, shape=MSO_SHAPE.RECTANGLE)
text(s, 1.25, 1.35, 9.8, 1.2, [dict(text="编排器 · 需求工程 → 软件设计 → 工作流编排", size=33, bold=True, color=WHITE)], anchor=MSO_ANCHOR.MIDDLE)
text(s, 1.25, 2.5, 9.4, 0.7, [dict(text="把设计规格变成可评审、可执行、可验证、可复验的软件交付物", size=19, color=RGBColor(0xDB, 0xEA, 0xFE))])
for i, t in enumerate(["多波次 Twin-Graph 编排", "节点证据契约", "独立 Edge 浏览器门禁", "缺陷台账 · 定向返工", "产物快照 ZIP"]):
    b = box(s, 1.25 + i * 2.3, 3.55, 2.22, 0.42, fill=RGBColor(0x1E, 0x3A, 0x8A), line=RGBColor(0x60, 0xA5, 0xFA), lw=0.8, radius=0.5)
    shape_text(b, [dict(text=t, size=10.5, bold=True, color=RGBColor(0xDB, 0xEA, 0xFE))])
text(s, 1.25, 5.45, 8.0, 1.1, [
    dict(text="A4 组 · 预答辩", size=18, bold=True, color=WHITE, space_after=6),
    dict(text="2026-12-28 · 12 分钟讲解（PPT + 现场演示）", size=13, color=RGBColor(0x93, 0xC5, 0xFD)),
])

# ---------------------------------------------------------------------------
# 02 Pain points -> answer
# ---------------------------------------------------------------------------
s = new_slide()
header(s, "01 · 问题与定位", "为什么做了这套验证体系：模型写代码之后，谁来证明它真的对？", "多 Agent 编排越来越常见，壁垒不在生成，而在「把标准变成可靠、自动化的验证」", 2)
pains = [
    ("模型自写测试不可信", "测试可以只测渲染函数、只调用 API，甚至删掉失败断言"),
    ("整包回退成本高", "门禁失败就重跑全部节点：上下文爆炸、重复花费、污染已通过模块"),
    ("交付物不可复验", "运行成功 ≠ 产品可运行：数据库、重启、浏览器交互没人独立验证"),
]
for i, (t, d) in enumerate(pains):
    x = ML + i * 4.06
    c = box(s, x, 1.85, 3.86, 1.42, fill=REDBG, line=REDBG, radius=0.1)
    text(s, x + 0.18, 1.98, 3.5, 0.3, [dict(text=f"痛点 {i+1}", size=11, bold=True, color=RED)])
    text(s, x + 0.18, 2.26, 3.55, 0.95, [dict(text=t, size=16, bold=True, color=INK, space_after=3), dict(text=d, size=12, color=BODY)])
text(s, ML, 3.42, CW, 0.3, [dict(text="编排器的答案", size=14, bold=True, color=BLUE)])
answers = [
    ("宿主证据契约", "每个节点声明 evidenceRequirements；P3.GATE 按 artifact / tests / browser / gate 证据判定并落库"),
    ("独立浏览器门禁", "Edge/Chrome 无头 CDP 实测：登录表单 → keyword 搜索过滤 → 加购 → 下单 → SQLite 行数 → 换端口重启后会话/订单仍在"),
    ("缺陷台账 · 定向返工", "缺陷逐条建档 → 按需求/文件范围派单 → 只回退责任节点及其下游 → 跨轮核销"),
    ("产物快照 + 复验", "成功后自动快照 ZIP + product-manifest.json（逐条 AC 结果、证据、启动命令），解压重跑测试仍全绿"),
]
for i, (t, d) in enumerate(answers):
    x = ML + (i % 2) * 6.1
    y = 3.8 + (i // 2) * 1.62
    box(s, x, y, 5.95, 1.48, fill=SOFT, line=LINE, radius=0.08)
    box(s, x, y, 0.08, 1.48, fill=BLUE, line=None, shape=MSO_SHAPE.RECTANGLE)
    text(s, x + 0.22, y + 0.12, 5.6, 0.32, [dict(text=t, size=15, bold=True, color=INK)])
    text(s, x + 0.22, y + 0.47, 5.6, 0.95, [dict(text=d, size=12.5, color=BODY, line_spacing=1.18)])

# ---------------------------------------------------------------------------
# 03 Architecture
# ---------------------------------------------------------------------------
s = new_slide()
header(s, "02 · 系统总览", "三子系统一编排器：从想法 / 规格到可复验交付", "本地运行：Node ≥ 24.4 · Web 工作台（React） + Electron 桌面 · SQLite(node:sqlite) · 21 个 verify 门禁 · 38 项测试", 3)
def arch_box(x, y, w, h, title, sub, fill=WHITE, line=BLUE, tcol=INK, s_col=MUTED, ts=14, ss=11):
    b = box(s, x, y, w, h, fill=fill, line=line, lw=1.2, radius=0.1)
    shape_text(b, [dict(text=title, size=ts, bold=True, color=tcol, space_after=2), dict(text=sub, size=ss, color=s_col)], anchor=MSO_ANCHOR.MIDDLE)
    return b

def arrow_r(x1, y1, x2, y2, color=BLUE):
    sh = s.shapes.add_shape(MSO_SHAPE.RIGHT_ARROW, Inches(x1), Inches(y1), Inches(x2 - x1), Inches(y2 - y1))
    sh.fill.solid(); sh.fill.fore_color.rgb = color; sh.line.fill.background(); sh.shadow.inherit = False
    return sh

arch_box(ML, 1.85, 2.1, 1.2, "想法 / 设计规格", "Markdown 规格 · PRD · PM JSON")
arrow_r(ML + 2.18, 2.2, ML + 2.62, 2.8)
arch_box(ML + 2.7, 1.85, 2.3, 1.2, "需求工程", "HAMA-Loop 讨论 · 四维评价 · 人工关口 · 不可变基线", fill=BLUEBG)
arrow_r(ML + 5.08, 2.2, ML + 5.5, 2.8)
arch_box(ML + 5.58, 1.85, 2.2, 1.2, "软件设计", "生成 · 校验 · 评审 · 冻结 · 交接", fill=BLUEBG)
arrow_r(ML + 7.86, 2.2, ML + 8.28, 2.8)
# orchestrator big box
orch = box(s, ML + 8.36, 1.85, 3.72, 2.5, fill=RGBColor(0x0B, 0x1B, 0x3A), line=RGBColor(0x0B, 0x1B, 0x3A), radius=0.08)
text(s, ML + 8.5, 1.95, 3.4, 0.3, [dict(text="工作流编排器", size=15, bold=True, color=WHITE)])
text(s, ML + 8.5, 2.28, 3.45, 1.95, [
    dict(text="结构化 / LLM PM 规划 → 模块 · 波次 · 切片", size=11, color=RGBColor(0xBF, 0xDB, 0xFE), space_after=4),
    dict(text="Twin-Graph：波内并行 · 波间 JOIN · LEAD 契约", size=11, color=RGBColor(0xBF, 0xDB, 0xFE), space_after=4),
    dict(text="并行执行：native-api 工具回路 / 编码智能体", size=11, color=RGBColor(0xBF, 0xDB, 0xFE), space_after=4),
    dict(text="P3.GATE 门禁 → 通过 → 产物快照 ZIP", size=11, color=RGBColor(0xBF, 0xDB, 0xFE), space_after=4),
    dict(text="失败 → 缺陷台账 → 定向返工", size=11, color=RGBColor(0xFD, 0xBA, 0x74), space_after=0),
])
# bottom row: verification system band
box(s, ML, 4.6, CW, 1.55, fill=SOFT, line=LINE, radius=0.06)
text(s, ML + 0.2, 4.68, 4, 0.3, [dict(text="贯穿全程的验证体系", size=13, bold=True, color=BLUE)])
ver = [("节点证据契约", "verificationClass · evidenceRequirements · 证据落库"), ("独立浏览器门禁", "Edge CDP：五页面 · 登录 · 搜索 · 加购 · 下单 · 重启持久化"), ("缺陷台账", "建档 · 派单 · 局部回退 · 跨轮核销"), ("方案反馈 · 变更失效", "五维评审 · 返工补丁 · 四档重跑策略")]
for i, (t, d) in enumerate(ver):
    x = ML + 0.2 + i * 3.06
    text(s, x, 5.0, 2.9, 0.3, [dict(text=t, size=12.5, bold=True, color=INK)])
    text(s, x, 5.3, 2.9, 0.75, [dict(text=d, size=10.5, color=MUTED)])
text(s, ML, 6.35, CW, 0.5, [dict(runs=[("技术栈：", 11.5, True, INK), ("TypeScript / React 19 / Vite / esbuild / node:sqlite(WAL+FTS5) / OpenAI 兼容 & Anthropic 协议（OpenCode Go 供应商）/ 参考基线 ", 11.5, False, MUTED), ("472cd7a", 11.5, False, MUTED), (" + 73 处本地修复 + 37 个新增文件（manifest 逐文件 sha256 登记）", 11.5, False, MUTED)])])

# ---------------------------------------------------------------------------
# 04 Workbench views
# ---------------------------------------------------------------------------
s = new_slide()
header(s, "03 · 工作台", "六个主视图覆盖全流程：不只生成，还能看、能改、能验收", "实时控制台通过 SSE 推送节点状态、会话块、审计与门禁证据", 4)
views = [
    ("需求工程", "HAMA-Loop：澄清 → 多角色讨论 → 四维独立评价 → 人工关口 → PRD → 不可变需求基线；A/B/C 返工回路"),
    ("编排设计台", "导入规格 / 预设 → 结构化 PM 分解 → Twin-Graph 图编辑 → 校验 → 隔离试运行 → 锁定版本 → 发布"),
    ("实时编排控制台", "节点图实时状态、节点输出、会话流、检查点、人工干预、暂停/恢复/重试、产物查看与 ZIP 下载"),
    ("方案反馈", "五维确定性评审（需求覆盖 / 粒度 / 依赖并行 / 门禁风险 / 验收可验证性）→ 反馈 → 补丁 → 自动复评 → 报告导出"),
    ("基础设施与模型池", "模型供应商与密钥保险库（仅内存 / 持久化）、能力适配、MCP、Skills、工程宪法、成本统计"),
    ("版本与日志审计", "锁定版本快照、历史产物列表、审计台账（SQLite + FTS5 全文检索）、一页纸验收报告"),
]
for i, (t, d) in enumerate(views):
    x = ML + (i % 3) * 4.06
    y = 1.8 + (i // 3) * 2.2
    box(s, x, y, 3.86, 2.0, fill=WHITE, line=LINE, radius=0.08)
    box(s, x, y, 3.86, 0.1, fill=BLUE, line=None, shape=MSO_SHAPE.RECTANGLE)
    text(s, x + 0.2, y + 0.2, 3.5, 0.35, [dict(text=t, size=16, bold=True, color=INK)])
    text(s, x + 0.2, y + 0.62, 3.5, 1.25, [dict(text=d, size=12, color=BODY, line_spacing=1.2)])

# ---------------------------------------------------------------------------
# 05 Twin-Graph
# ---------------------------------------------------------------------------
s = new_slide()
header(s, "04 · 核心机制①", "Twin-Graph 多波次编排：波内并行、波间汇聚、每波一个区块主 DEV", "校园案例：15 模块 / 23 需求 / 15 验收 → 6 波 / 45 规划节点", 5)
waves = [
    ("P1", "规划", "P1.T1 解析规格 → 分波计划", BLUE),
    ("W1", "共享契约 · 账号 · 数据", "LEAD → T1 账号 / T10 数据 / T11 权限 / T13 共享 → JOIN", BLUE),
    ("W2", "商品 · 搜索 · 购物车 · 订单 · 支付", "LEAD → T2 / T3 / T4 / T5 / T6 / T7 / T8 / T9 / T12 → JOIN", BLUE),
    ("W3–W5", "消息 · 评价 · 管理后台 · 持久化", "LEAD → 实现切片 → JOIN", BLUE),
    ("W6", "部署健康检查 · 集成", "LEAD → T14 ops / STD 标准集成 → JOIN → CKPT → D1 路由", BLUE),
    ("P3", "门禁", "GATE（AC 逐条 + 浏览器门禁）→ 通过 SC/CKPT/DONE；失败 RST 回退", GREEN if False else PURPLE),
]
for i, (w, t, d, col) in enumerate(waves):
    y = 1.78 + i * 0.7
    b = box(s, ML, y, 0.95, 0.56, fill=col, line=None, radius=0.15)
    shape_text(b, [dict(text=w, size=13, bold=True, color=WHITE)])
    box(s, ML + 1.05, y, 7.6, 0.56, fill=SOFT, line=LINE, radius=0.1)
    text(s, ML + 1.2, y + 0.05, 7.35, 0.5, [dict(runs=[(t + "  ", 12.5, True, INK), (d, 11, False, MUTED)], size=12)])
side = box(s, ML + 8.85, 1.78, 3.2, 4.15, fill=BLUEBG, line=BLUEBG, radius=0.06)
text(s, ML + 9.02, 1.9, 2.9, 3.9, [
    dict(text="编排器要点", size=14, bold=True, color=BLUE_D, space_after=8),
    dict(text="◆ 波内节点并行执行，maxParallelWorkers 可配", size=11.5, color=BODY, space_after=6),
    dict(text="◆ 每波 LEAD 只对上暴露一份区块契约，控制上下文", size=11.5, color=BODY, space_after=6),
    dict(text="◆ 波间 JOIN 屏障 + 检查点（Git tag + 恢复引用）", size=11.5, color=BODY, space_after=6),
    dict(text="◆ 有界返工 3 轮：按缺陷责任节点局部回退，下游一并重置、兄弟分支保留", size=11.5, color=BODY, space_after=6),
    dict(text="◆ 运行时修正节点（GHOST）：不改锁版快照的动态补丁", size=11.5, color=BODY, space_after=6),
    dict(text="◆ 静态 Router 壳：baseline / risk_aware（追加 P2.EXT）", size=11.5, color=BODY, space_after=0),
])
text(s, ML, 6.1, CW, 0.6, [dict(runs=[("本次实跑：", 12, True, INK), ("40/41 节点 succeeded · 1 个条件节点跳过（P2.EXT）· 3 轮有界返工 · 41 个节点含 1 个运行时修正节点 GHOST.1", 12, False, BODY)])])

# ---------------------------------------------------------------------------
# 06 Verification contract
# ---------------------------------------------------------------------------
s = new_slide()
header(s, "05 · 核心机制②", "节点证据契约：每个节点必须交什么证据，由宿主判定而不是模型自述", "verificationClass + evidenceRequirements → P3.GATE 证据判定 → 写回 node_attempts.evidence_json", 6)
rows = [
    ["证据类别", "宿主如何判定", "本次实跑（P3.GATE 第 6 次尝试）"],
    ["artifact", "最终 diff 中该节点 fileScope 内命中的真实文件数", "全部实施切片有真实文件（说明性文件单独拦截）"],
    ["tests", "AC 命令全部通过 + AC 声明的测试文件存在且含真实用例", "15 个测试文件通过（70 用例，v2 扩展后 73）"],
    ["browser", "独立 Edge/Chrome 浏览器门禁通过", "passed：真实浏览器渲染与登录表单检查通过"],
    ["gate", "命令门禁通过（AC 逐条执行，非整包 node --test）", "passed：AC 验收命令（15 条）通过"],
    ["human / qa / selfcheck", "对应节点最终成功（本次未开启人工 / QA / 安全评审）", "P3.SC 自检通过"],
]
table(s, ML, 1.8, CW, rows, [1.55, 5.0, 5.55], row_h=0.48, font_size=11.5, head_size=12)
text(s, ML, 4.9, CW, 0.3, [dict(text="节点结束前的本地证据闭环", size=13, bold=True, color=BLUE_D)])
text(s, ML, 5.22, 6.0, 1.3, [dict(text="原生执行器在节点结束前原位核验 artifact 与 AC 声明的测试文件；缺失时带着具体缺失路径把模型退回工具循环（最多 2 次），而不是等最终门禁才发现。", size=12, color=BODY, line_spacing=1.2)])
text(s, ML + 6.3, 5.22, 6.1, 1.3, [dict(text="P3.GATE 把每个节点的证据结果写回 node_attempts.evidence_json，运行详情 attempts[].evidence 可逐条核对 passed / missing，避免「只看模型自述」。", size=12, color=BODY, line_spacing=1.2)])

# ---------------------------------------------------------------------------
# 07 Browser gate
# ---------------------------------------------------------------------------
s = new_slide()
header(s, "06 · 核心机制③", "独立浏览器门禁：不信模型自写的测试，宿主自己开一个真实 Edge", "src/engines/browser-gate.ts · 不依赖模型自写测试 · 每次门禁自动执行", 7)
steps = ["随机端口启动真实 src/web/server.mjs（临时 DB_PATH）", "Edge 无头 CDP 渲染 / /products /cart /orders /profile", "未登录访问购物车/订单 → 必须出现登录引导", "/profile 可见登录表单（studentId + name）→ 提交登录", "/products 提交 keyword 搜索 → 结果必须真实过滤为空", "重新进入 /products 加购 → /cart 下单 → /orders 出现新订单", "检查 SQLite：≥3 张用户表、行数增长（6→9 行 → v2 12 表）", "换随机端口重启服务（cookie 共享 / localStorage 不共享）→ 会话与订单仍在"]
for i, t in enumerate(steps):
    col, row = i % 2, i // 2
    x = ML + col * 6.1
    y = 1.8 + row * 0.72
    b = box(s, x, y, 0.42, 0.42, fill=BLUE, line=None, shape=MSO_SHAPE.OVAL)
    shape_text(b, [dict(text=str(i + 1), size=12, bold=True, color=WHITE)])
    text(s, x + 0.55, y - 0.02, 5.4, 0.6, [dict(text=t, size=12, color=BODY)], anchor=MSO_ANCHOR.MIDDLE)
log = box(s, ML, 4.85, CW, 1.35, fill=RGBColor(0x0B, 0x1B, 0x3A), line=None, radius=0.05)
text(s, ML + 0.2, 4.95, CW - 0.4, 1.2, [
    dict(text="[browser-gate] PASS: / PASS; /products PASS; /cart PASS; /cart auth-guard PASS; /orders PASS; /orders auth-guard PASS;", size=10.5, color=RGBColor(0x86, 0xEF, 0xAC), space_after=2),
    dict(text="/profile PASS; sqlite-baseline PASS(12 tables/5 rows); login-form PASS; login PASS; search PASS; add-to-cart PASS; order PASS;", size=10.5, color=RGBColor(0x86, 0xEF, 0xAC), space_after=2),
    dict(text="sqlite PASS(12 tables/10 rows); restart-session PASS; restart-order PASS", size=10.5, color=RGBColor(0x86, 0xEF, 0xAC), space_after=0),
], anchor=MSO_ANCHOR.MIDDLE)
text(s, ML, 6.3, CW, 0.5, [dict(text="只有内存 Map / 样例数据 / 没有重启持久化的实现会被拒绝；v1 产物即因此暴露「空库无种子商品」的真实缺陷（见后）。", size=11.5, color=MUTED)])

# ---------------------------------------------------------------------------
# 08 Defect ledger
# ---------------------------------------------------------------------------
s = new_slide()
header(s, "07 · 核心机制④", "缺陷台账：逐条核销 + 定向回退，不再一错就整包重跑", "normalizeDefects → 派单 → computeTargetedRewind → carryForwardDefects", 8)
flow = ["门禁/审校输出", "抽取 finding", "分类·严重度", "派单到责任节点", "局部回退（责任节点+下游）", "跨轮核销（复发升级）"]
for i, t in enumerate(flow):
    x = ML + i * 2.04
    b = box(s, x, 1.82, 1.86, 0.58, fill=BLUE if i in (0, 5) else BLUEBG, line=BLUE, lw=0.8, radius=0.2)
    shape_text(b, [dict(text=t, size=11.5, bold=True, color=WHITE if i in (0, 5) else BLUE_D)])
    if i < len(flow) - 1:
        ar = s.shapes.add_shape(MSO_SHAPE.RIGHT_ARROW, Inches(x + 1.88), Inches(2.03), Inches(0.14), Inches(0.16))
        ar.fill.solid(); ar.fill.fore_color.rgb = BLUE; ar.line.fill.background(); ar.shadow.inherit = False
rows = [
    ["#", "缺陷", "指向", "派单 / 处理", "结果"],
    ["BUG-R1-01", "AC-11 五页面不可访问（/products/:id 500）", "test/ui-smoke.test.mjs", "P2.T12 修复查询列", "返工#1 后核销"],
    ["BUG-R2-01", "AC-12 重启恢复测试失败（seed 重复插入）", "test/health-restart.test.mjs", "共担简报 → P2.T15 修 harness；后由 GHOST.1 对齐 /readyz", "核销（AC-12 passed）"],
    ["BUG-R2-02", "AC-14 并发下单失败（PRAGMA 顺序）", "test/concurrency.test.mjs", "共担简报 → P2.T15 修 worker", "返工#2 后核销"],
    ["BUG-R3-01/02", "浏览器门禁：/products 搜索前无可加购商品", "src/web/server.mjs", "P2.T12 补空库种子商品", "返工#3 后核销"],
    ["BUG-R3-03", "browser-gate FAIL（连带 SKIP）", "graph", "未派单 → 整包回退 36 节点", "已核销"],
]
table(s, ML, 2.6, CW, rows, [1.2, 3.25, 2.1, 3.55, 1.6], row_h=0.56, font_size=10.5, head_size=11)
text(s, ML, 6.1, CW, 0.6, [dict(runs=[("本次实跑：", 12, True, INK), ("6 条缺陷 · 5 条 verified · 3 轮有界返工 · 局部回退比整包少重跑 7–19 个节点", 12, False, BODY)])])

# ---------------------------------------------------------------------------
# 09 Case spec
# ---------------------------------------------------------------------------
s = new_slide()
header(s, "08 · 真实案例", "非玩具规格：校园二手交易平台「像真系统一样必须落库、能并发、能重启」", "2026-12-22 升级：从「内存 Map + sampleProducts()」的演示原型 → 真实持久化与事务约束", 9)
cards = [
    ("23 需求 / 15 验收 / 15 模块", "16 FR + 7 NFR；新增 NFR-07 持久化；AC-01 ~ AC-15", BLUE, BLUEBG),
    ("node:sqlite + DB_PATH", "Node 24 内置；DB_PATH 注入；启动幂等迁移；至少 3 张用户表（禁止单 JSON blob）", GREEN, GREENBG),
    ("SQLite 写事务 + 并发", "下单 / 取消 / 支付回调 / 退款在写事务内完成；AC-14：20 独立连接并发下单，恰好 5 单成功不超卖", PURPLE, PURPLEBG),
    ("重启持久化 + 搜索", "AC-13：迁移 / 重启后账号·会话·订单·支付幂等仍在；AC-15：万级商品 p95<300ms；AC-03：keyword 真实过滤 SQLite", AMBER, AMBERBG),
    ("浏览器可操作页面", "npm start → src/web/server.mjs；/ /products /products/:id /cart /orders /profile；登录表单 studentId+name", BLUE, BLUEBG),
    ("空库种子商品", "独立门禁使用全新临时 DB_PATH；空库首次启动幂等预置 4 件已发布商品（写 SQLite，非硬编码数组）", GREEN, GREENBG),
]
for i, (t, d, col, bg) in enumerate(cards):
    x = ML + (i % 3) * 4.06
    y = 1.8 + (i // 3) * 2.2
    box(s, x, y, 3.86, 2.0, fill=bg, line=bg, radius=0.08)
    text(s, x + 0.2, y + 0.16, 3.5, 0.65, [dict(text=t, size=15.5, bold=True, color=col)])
    text(s, x + 0.2, y + 0.82, 3.5, 1.1, [dict(text=d, size=12, color=BODY, line_spacing=1.2)])
text(s, ML, 6.25, CW, 0.5, [dict(text="规格 -> 结构化 PM 展开：6 波 / 45 节点；AC-13/14/15 为本次新增的三条硬验收。", size=12, color=MUTED)])

# ---------------------------------------------------------------------------
# 10 Run results (numbers)
# ---------------------------------------------------------------------------
s = new_slide()
header(s, "09 · 实跑结果", "实跑成功：15/15 AC + 独立浏览器门禁全 PASS", "run-c8fb557e · WF-002 v1.0 · 2026-12-27 08:48Z→16:26Z · deepseek-v4-pro via opencode-go · microservice_hardened / structural / baseline / 3 workers", 10)
kpis = [
    ("succeeded", "运行状态", GREEN, GREENBG),
    ("40 / 41", "节点成功（1 跳过）", BLUE, BLUEBG),
    ("15 / 15", "AC passed", GREEN, GREENBG),
    ("$18.22", "实际花费 / 预算 $20", AMBER, AMBERBG),
    ("3 轮", "有界返工（3/3）", PURPLE, PURPLEBG),
    ("7.6 h", "总耗时", MUTED, SOFT),
]
for i, (num, lbl, col, bg) in enumerate(kpis):
    x = ML + i * 2.04
    box(s, x, 1.82, 1.9, 1.32, fill=bg, line=bg, radius=0.1)
    nsize = 25 if len(num) <= 6 else 17
    text(s, x + 0.08, 1.92, 1.74, 0.6, [dict(text=num, size=nsize, bold=True, color=col, align=PP_ALIGN.CENTER)], anchor=MSO_ANCHOR.MIDDLE)
    text(s, x + 0.1, 2.58, 1.72, 0.45, [dict(text=lbl, size=11.5, color=BODY, align=PP_ALIGN.CENTER)])
rows = [
    ["验收 / 证据", "结果"],
    ["产物清单 acResults", "15/15 passed（AC-01 … AC-15，含 AC-13 持久化 / AC-14 并发 / AC-15 性能）"],
    ["从 ZIP 重新解压逐条 AC 命令", "15/15 文件通过，70 用例（v1）；v2 扩展后 16 文件 / 73 用例；npm test 同样全过"],
    ["P3.GATE 第 6 次尝试证据", "gate passed · tests 15 个文件通过 · browser 通过（真实浏览器渲染与登录表单检查通过）"],
    ["产物快照", "112 文件 / 492 KB · README.md · npm start · ZIP SHA-256 29b28fab…d5c"],
    ["花费 / token", "$18.220841 · 输入 23.51M（缓存 20.17M）· 输出 1.13M"],
]
table(s, ML, 3.35, CW, rows, [3.3, 8.8], row_h=0.52, font_size=11.5, head_size=12)

# ---------------------------------------------------------------------------
# 11 Product screenshots (v2)
# ---------------------------------------------------------------------------
s = new_slide()
header(s, "10 · 产物界面", "校园二手交易平台 v2：三端闭环 + 沙箱支付 + 评价投诉消息", "买家 / 卖家 / 运营管理员三端；在编排器产物（v1）基础上人工加厚，15 条 AC 仍全过并新增 3 项 v2 端到端用例（73 用例全绿）", 11)
shots = [
    ("02-products-1440.png", "商品列表 / 搜索筛选"),
    ("03-product-detail-1440.png", "商品详情 / 评价"),
    ("08-orders-1440.png", "我的订单 / 状态流转"),
    ("15-seller-1440.png", "卖家中心 / 发布 + 发货"),
    ("16-admin-1440.png", "运营后台 / 看板 + 审计"),
    ("17-messages-1440.png", "站内消息（按订单隔离）"),
]
W, H = 3.55, 2.2
for i, (fn, cap) in enumerate(shots):
    x = ML + (i % 3) * 4.06
    y = 1.78 + (i // 3) * 2.62
    p = os.path.join(SHOTS, fn)
    if os.path.exists(p):
        s.shapes.add_picture(p, Inches(x), Inches(y), Inches(W), Inches(H))
        box(s, x, y, W, H, fill=None, line=LINE, lw=0.75, radius=0.02)
    text(s, x, y + H + 0.02, W, 0.3, [dict(text=cap, size=11, bold=True, color=BODY, align=PP_ALIGN.CENTER)])

# ---------------------------------------------------------------------------
# 12 Old vs New
# ---------------------------------------------------------------------------
s = new_slide()
header(s, "11 · 新旧对比", "旧 WF-020（旧规格） vs 新 WF-002（非玩具规格）", "同一案例，两次实跑：差别不在「能不能跑」，在「是不是真的落库、能不能复验」", 12)
rows = [
    ["维度", "旧 WF-020（run-aad0198f）", "新 WF-002（run-c8fb557e）"],
    ["数据层", "进程内 Map + sampleProducts()（8 处引用），无 SQLite", "node:sqlite 14 张业务表 + Web 12 表，DB_PATH + 启动幂等迁移"],
    ["重启持久化", "重启即丢", "换端口重启后会话、订单仍在（restart-session / restart-order PASS）"],
    ["事务与并发", "无", "SQLite 写事务；AC-14 20 连接并发恰好成交 5 单不超卖"],
    ["搜索", "内存数组过滤", "SQLite 查询 + 索引；AC-15 万级 p95<300ms；浏览器实测 keyword 过滤"],
    ["验收", "12 AC / 81 自写 HTTP 测试 / 49 文件", "15 AC / 70 用例（v2 73）/ 112 文件（v2 113）+ 独立 Edge 浏览器门禁"],
    ["浏览器验证", "自写 HTTP 表单测试，无独立无头浏览器点击", "宿主 browser-gate.ts 驱动真实 Edge：登录/搜索/加购/下单/SQLite/重启"],
]
table(s, ML, 1.8, CW, rows, [1.7, 5.0, 5.4], row_h=0.6, font_size=11, head_size=12)

# ---------------------------------------------------------------------------
# 13 Run story / resilience
# ---------------------------------------------------------------------------
s = new_slide()
header(s, "12 · 运行过程", "一次真实长跑：3 轮返工 + 3 类瞬时故障，每个问题都被定位到机制层面", "不是「重跑一次就好了」：每类失败都变成了编排器的一条规则或一次验证", 13)
events = [
    ("09:39", "门禁 #1 失败：AC-11 /products/:id 500", "BUG-R1-01 → P2.T12 修复 → 返工 #1 重置 17 节点"),
    ("09:56", "门禁 #2 失败：AC-12 / AC-14（测试 harness 自身缺陷）", "BUG-R2-01/02 派给了改不了 test/** 的实现节点 → 增加「文件范围共担简报」，P2.T15 修复 → 核销"),
    ("09:58–14:50", "HTTP 429 限流 / fetch failed（undici 网络层）/ P2.T4 600s 超时", "传输层识别 cause 链 + 指数退避 + 4 次尝试；SQLite 实现超时 600→900s；重试节点后通过"),
    ("15:19", "门禁 #3：15 条 AC 全过，但浏览器门禁失败：空库无商品可加购", "规格与 Web 提示新增「空库种子商品」；P2.T12 重跑补 seedProductsIfEmpty → 浏览器门禁全 PASS"),
    ("16:23", "门禁 #5：/readyz 被改成 {ready:true}，AC-12 复发", "插入运行时修正节点 GHOST.1（只改 /readyz 契约），retry-node 踢调度"),
    ("16:26", "门禁 #6 PASS → P3.SC → P3.CKPT → DONE → succeeded", "产物快照 112 文件 / 492 KB；SHA-256 29b28fab…d5c"),
]
for i, (t, e, a) in enumerate(events):
    y = 1.78 + i * 0.74
    box(s, ML, y, 1.25, 0.6, fill=BLUE_D, line=None, radius=0.15)
    text(s, ML, y + 0.12, 1.25, 0.4, [dict(text=t, size=10.5, bold=True, color=WHITE, align=PP_ALIGN.CENTER)])
    text(s, ML + 1.4, y - 0.02, 4.9, 0.66, [dict(text=e, size=11.5, bold=True, color=INK)], anchor=MSO_ANCHOR.MIDDLE)
    text(s, ML + 6.4, y - 0.02, 5.7, 0.66, [dict(text=a, size=10.5, color=BODY)], anchor=MSO_ANCHOR.MIDDLE)

# ---------------------------------------------------------------------------
# 14 Engineering improvements
# ---------------------------------------------------------------------------
s = new_slide()
header(s, "13 · 工程改进", "本轮对编排器的 6 项改进：每条都有回归门禁与 manifest 登记", "任何 src/ 或 verify/ 改动 → 更新 docs/reference-manifest.json 的 sha256 与 reason → verify-reference → check.mjs", 14)
impr = [
    ("传输层重试加固", "识别 fetch failed 的 cause 链；408/429/5xx 与瞬时网络错误指数退避 1s→8s；工作流节点 4 次尝试", "verify/transport-retry.verify.ts"),
    ("缺陷共担简报", "目标文件落在本节点 fileScope 的缺陷也收到简报并标明原主责：测试切片能修 test/** 自身缺陷", "verify/defect-brief-shared.verify.ts"),
    ("SQLite 实现超时 900s", "返工排查中 600s 仍被截断（P2.T4），与测试切片对齐", "orchestrator.ts（manifest 登记）"),
    ("空库种子商品约束", "规格与 Web 生成提示同步要求：全新 DB_PATH 空库首次启动幂等预置已发布种子商品", "verify/web-seed-guidance.verify.ts"),
    ("产物快照等待", "产物路由读取前等待异步快照落盘，修复 agent-coder-bridge 偶发 /product/manifest 404", "http-router.ts + orchestrator.ts"),
    ("角色模板补齐", "重建交接包缺失的 .claude/agents/orchestration-*.md 10 个角色文件", "node scripts/check.mjs exit 0"),
]
for i, (t, d, v) in enumerate(impr):
    x = ML + (i % 2) * 6.1
    y = 1.8 + (i // 2) * 1.52
    box(s, x, y, 5.95, 1.38, fill=SOFT, line=LINE, radius=0.08)
    text(s, x + 0.2, y + 0.1, 5.6, 0.3, [dict(text=t, size=14.5, bold=True, color=INK)])
    text(s, x + 0.2, y + 0.42, 5.6, 0.62, [dict(text=d, size=11, color=BODY)])
    text(s, x + 0.2, y + 1.03, 5.6, 0.3, [dict(text="证据：" + v, size=10, color=BLUE)])

# ---------------------------------------------------------------------------
# 14 Native CLI agent thread (2026-12-28)
# ---------------------------------------------------------------------------
s = new_slide()
header(s, "14 · 原生 CLI Agent 线程", "执行线程升级：把节点执行从受限工具回路扩到本机 OpenCode CLI", "scripts/opencode-cli-agent.mjs 接入 agent-coder 执行桥（隔离 worktree · 预检人工门禁 · 验收命令）；单节点 / 2 波 3 节点 succeeded；整案 R1 门禁 4 轮未收敛 → 契约对齐 R2 succeeded（0 返工 · 97 分钟）", 15)
steps = [
    ("编排器 executeCoderNode", "agent-coder 执行桥：角色提示词（frontend 模板）写入 stdin；cwd = 隔离 git worktree"),
    ("scripts/opencode-cli-agent.mjs", "读 stdin → opencode-cli.exe run --format json --auto -m opencode-go/deepseek-v4.1-flash <prompt>"),
    ("原生 CLI Agent 工具循环", "read / edit / shell … JSONL 事件流原样透传 → 会话块 + SSE session.chunk"),
    ("gateCommand 验收", "node --test test/ui-smoke.test.mjs test/marketplace-v2.test.mjs → 11/11 通过"),
    ("产物快照", "113 文件 · acResults passed · 独立功能验证：相似商品推荐区块"),
]
for i, (t, d) in enumerate(steps):
    y = 1.78 + i * 0.62
    b = box(s, ML, y, 0.44, 0.44, fill=BLUE, line=None, shape=MSO_SHAPE.OVAL)
    shape_text(b, [dict(text=str(i + 1), size=12, bold=True, color=WHITE)])
    text(s, ML + 0.56, y - 0.06, 6.5, 0.58, [dict(runs=[(t + "：", 12, True, INK), (d, 10.5, False, BODY)], size=11)], anchor=MSO_ANCHOR.MIDDLE)
box(s, ML + 7.2, 1.78, 4.9, 3.45, fill=BLUEBG, line=BLUEBG, radius=0.06)
text(s, ML + 7.36, 1.84, 4.6, 3.45, [
    dict(text="实跑：单节点 + 多波次 + 整案 · 多 CLI", size=12.5, bold=True, color=BLUE_D, space_after=3),
    dict(text="◆ run-25ae996f：START → P2.T1(agent-coder) → DONE；31.5s；gatePassed；门禁 11/11；改动 pages.mjs「相似商品推荐」", size=9.3, color=BODY, space_after=2),
    dict(text="◆ run-fb82f399：START → { A 前端 ∥ B 领域+单测 } → C 集成+端到端 → GATE → DONE；波 1 并行（A 71s / B 18s）→ C 26s → 门禁 11s，总 1m48s；81 测试全过；acResults 3/3", size=9.3, color=BODY, space_after=2),
    dict(text="◆ 整案 run-1a9e8c24（24 task 全切 CLI）：24/24 succeeded（首轮 ~1h14m、175 文件、自写 34 测试全过）；门禁 4 类契约缺口 4 轮未收敛 → 人工取消", size=9.3, color=BODY, space_after=2),
    dict(text="◆ 契约对齐 + 重跑 run-e445001c（WF-009）：succeeded · 0 返工 · 97 分钟 · 23/23 可执行 task（+1 跳过）· 172 文件 · 15/15 AC + 独立浏览器门禁 PASS · 独立复验 43/43 测试", size=9.3, color=BODY, space_after=2),
    dict(text="◆ 多 CLI：claude / codex / gemini 包装器（同一契约，假 CLI 回归）+ bpq engines 探测 12 候选（识别 opencode v2.6.7）", size=9.3, color=BODY, space_after=2),
    dict(text="◆ 预检 human_gate 批准；spentUsd=0（OpenCode 订阅）· 回归：verify/opencode-cli-agent、multi-cli-agent、cli-contract", size=9.3, color=BODY, space_after=0),
])
p = os.path.join(SHOTS, "20-similar-products-1440.png")
if os.path.exists(p):
    s.shapes.add_picture(p, Inches(ML), Inches(5.22), Inches(2.1), Inches(1.58))
    box(s, ML, 5.22, 2.1, 1.58, fill=None, line=LINE, lw=0.75, radius=0.02)
text(s, ML + 2.3, 5.5, 4.7, 1.1, [dict(text="截图：/products/1（二手 iPhone 13）底部出现「相似商品推荐」→ 二手 iPad 10 ¥1599.00；无同分类商品的 /products/2 不渲染该区块（送审/04-验收材料/screenshots/20-similar-products-1440.png）", size=10.5, color=MUTED, line_spacing=1.2)])

# ---------------------------------------------------------------------------
# 15 V-Bench verification benchmark (2026-12-28)
# ---------------------------------------------------------------------------
s = new_slide()
header(s, "15 · V-Bench v2.1 三评估轴验证基准", "3 套件 × 67 突变体（57 缺陷 + 10 对照）：检出 57/57、漏检 0、误报 0", "benchmark/（mutants*.mjs + vbench-multi.mts + dataset/）可复跑，约 3.5 分钟", 16)
vbench_rows = [
    ("3 套件 67 突变体", "Product A campus-v2（native-api v2 · 113 文件 / 73 测试 · 31 缺陷 + 3 对照）；Product C cli-r2（原生 CLI 线程 R2 独立实现 · 172 文件 / 43 测试 · 17 缺陷 + 3 对照）；第三轴 preflight（mini-shop 夹具 · 6 文件 · 9 结构缺陷 + 4 对照）"),
    ("三评估轴互补", "静态预检 inspectProjectStructure（毫秒级：导入/依赖/清单/HTML 入口）· AC 测试层 node --test · 独立浏览器门禁真实 Edge 登录→搜索→加购→下单→SQLite→换端口重启"),
    ("判定与误报", "预检：category + path 命中；测试：退出码非 0；门禁：passed=false；10 个对照全部通过（含无扩展名可解析导入）→ 误报 0"),
    ("检出 57/57", "两产物 48 缺陷 48/48（测试层 45 · 门禁 11 · 仅门禁 3：M02 种子商品 / M04 下单按钮 / M20 列表加购按钮）；第三轴 9/9；漏检 0"),
    ("消融（两产物）", "Product A：仅测试 28/31 → 仅门禁 7/31 → 组合 31/31；Product C：17/17 → 4/17 → 17/17；对照误报均 0"),
    ("真实产物 Product B", "整案 CLI 线程 R1 首轮快照（175 文件）：自写 34/34 测试全过，独立浏览器门禁 FAIL（/products 搜索前没有可加购商品）→ 门禁抓到真实缺口"),
]
for i, (t, d) in enumerate(vbench_rows):
    y = 1.72 + i * 0.63
    b = box(s, ML, y, 0.42, 0.42, fill=BLUE, line=None, shape=MSO_SHAPE.OVAL)
    shape_text(b, [dict(text=str(i + 1), size=11.5, bold=True, color=WHITE)])
    text(s, ML + 0.54, y - 0.07, 6.95, 0.6, [dict(runs=[(t + "：", 11.5, True, INK), (d, 9.8, False, BODY)], size=10.5)], anchor=MSO_ANCHOR.MIDDLE)
box(s, ML + 7.7, 1.72, 4.35, 3.98, fill=GREENBG, line=GREENBG, radius=0.06)
text(s, ML + 7.86, 1.8, 4.05, 3.85, [
    dict(text="结果卡（2026-12-28 · 三评估轴约 3.5 分钟）", size=13, bold=True, color=GREEN, space_after=3),
    dict(text="◆ 种子缺陷 57 / 57 检出（100%）· 漏检 0 · 误报 0", size=10.5, bold=True, color=INK, space_after=2),
    dict(text="◆ 两产物：A 31/31（123s）· C 17/17（89s）", size=9.8, color=BODY, space_after=2),
    dict(text="◆ 第三轴 preflight：9/9 · 对照 4/4 · <1s", size=9.8, color=BODY, space_after=2),
    dict(text="◆ 两产物 AC 测试层 45/48 · 门禁 11/48", size=9.8, color=BODY, space_after=2),
    dict(text="◆ 两层均检出 8 · 仅测试 37 · 仅门禁 3", size=9.8, color=BODY, space_after=2),
    dict(text="◆ 对照 10 / 10 通过 · 数据集 67 条", size=9.8, color=BODY, space_after=2),
    dict(text="◆ bpq bench（第 10 命令）可读结果", size=9.8, color=BODY, space_after=6),
    dict(text="消融 A：28/31 → 7/31 → 31/31", size=9.5, color=MUTED, space_after=1),
    dict(text="C：17/17 → 4/17 → 17/17 · 误报均 0", size=9.5, color=MUTED, space_after=0),
])
text(s, ML, 5.62, 7.4, 1.1, [dict(text="证据：benchmark/results/vbench-v2.md · vbench-report.md · vbench-cli-r2-report.md · vbench-preflight-report.md · vbench-ablation.md；复跑：benchmark/vbench-multi.mts --jobs 3 | --ablation | vbench-preflight.mts", size=10, color=MUTED, line_spacing=1.2)])

# ---------------------------------------------------------------------------
# 16 Platform delivery & engineering highlights (2026-12-28)
# ---------------------------------------------------------------------------
s = new_slide()
header(s, "16 · 平台化交付与工程亮点", "从验证基准到发布包：每一块都有可复验数字", "docs/ + benchmark/ + 送审/ 全部可复跑 · 2026-12-28", 17)
peer_rows = [
    ["能力块", "交付内容", "可复验数字"],
    ["验证基准 V-Bench v2.1", "3 套件 × 67 突变体（57 缺陷 + 10 对照；第三轴静态预检）+ 消融 + 公开数据集 + Product B", "57/57 · 仅门禁 3 · 预检 9/9 · 误报 0"],
    ["扩展中心：89 插件 / 204 技能 / 36 API 预设", "plugins/ 89 个审计插件（5 分类 / 97 规则，含契约自测）+ skills/ 200 张技能卡 + 36 个多供应商预设（4 协议 / 89 模型）+ 15 脚手架 · 29 案例", "89/89 命中 · 干净 0 · 规则 97 · 模型 89"],
    ["CLI 与多引擎", "bpq CLI（13 命令，含 extensions / presets / skills）+ 4 个原生 CLI 线程包装器", "14 组离线回归 · 12 候选探测 · 4 包装器"],
    ["交付复验与发布包", "交付复验 + 便携 Web 发布包 + Windows 桌面发布包（Electron 44 冒烟）", "73/73 · 门禁 PASS · 便携 1.6MB · 桌面 160.1MB"],
    ["产品、文档与运营", "31 件种子目录（20 院系 / 12 分类 / 5 校区）+ R1/R2 产物源码 + 落地页/文档站 UI v2（6 页）+ GitHub Pages + CI", "32 商品 · 32 门禁 · 文档站 6 页 · Pages 200"],
]
table(s, ML, 1.8, 7.5, peer_rows, [1.9, 3.05, 2.55], row_h=0.62, font_size=10, head_size=10.5)
box(s, ML + 7.7, 1.8, 4.35, 3.98, fill=BLUEBG, line=BLUEBG, radius=0.06)
text(s, ML + 7.86, 1.88, 4.05, 3.85, [
    dict(text="边界与下一步（诚实版）", size=12.5, bold=True, color=BLUE_D, space_after=3),
    dict(text="◆ 验证体系：证据契约 · 独立门禁 · 缺陷台账 · 静态预检第三轴 · V-Bench v2.1 57/57 + 消融 + Product B · 交付复验 PASS", size=9.8, color=BODY, space_after=2),
    dict(text="◆ Benchmark：3 套件 × 67 突变体（57 缺陷 + 10 对照）+ 公开数据集 + 消融；真实产物为同领域两份实现，跨领域题库待补", size=9.8, color=BODY, space_after=2),
    dict(text="◆ 执行线程：4 个 CLI 包装器 + 探测 12 候选；OpenCode 单节点/多波次/整案 R2 succeeded（0 返工 · 97 分钟）；claude/codex/gemini 仅夹具回归", size=9.8, color=BODY, space_after=2),
    dict(text="◆ 产品化：便携 1.6MB + 桌面 zip 160.1MB（冒烟 2.8s 退出）+ 文档站/落地页 UI v2（6 页）+ GitHub Pages 上线 + bpq CLI 13 命令", size=9.8, color=BODY, space_after=2),
    dict(text="◆ 扩展中心：89 审计插件（97 规则）+ 204 技能 + 36 API 预设 + 15 脚手架 + 29 案例；插件契约 178 用例全过", size=9.8, color=BODY, space_after=2),
    dict(text="◆ 规模：提交约 1170 文件（89 插件包 / 200 技能卡 / 15 脚手架 / 29 案例 / R1+R2 产物源码）", size=9.8, color=BODY, space_after=2),
    dict(text="◆ 下一步：跨领域题库 · 多 CLI 真跑 · 桌面 GUI 验收 · 在线插件市场", size=9.8, color=BODY, space_after=0),
])
text(s, ML, 5.62, 7.4, 1.1, [dict(text="证据：docs/extensions.md · docs/skills.md · docs/api-presets.md · docs/bpq-cli.md · 送审/04-验收材料/{extensions,benchmark,bpq-cli,delivery-reverify,release} · site/docs/extensions.html", size=10, color=MUTED, line_spacing=1.2)])

# ---------------------------------------------------------------------------
# 17 Boundaries
# ---------------------------------------------------------------------------
s = new_slide()
header(s, "17 · 边界与说明", "哪些还是模拟 / 没做：如实说明，不夸大", "以下边界在 README、验收报告与答辩中保持一致口径", 18)
items = [
    ("校园 SSO 仍为本地模拟", "登录用学号 + 姓名绑定；campusAuthCallback 接收 campusToken 但只透传，未接真实校园统一身份认证网关"),
    ("支付是沙箱", "HMAC-SHA256 回调签名与持久化幂等去重是真实实现；网关为 createSandboxGateway 本地模拟，不接第三方支付"),
    ("执行线程", "默认仍是受限原生 API 工具回路；原生 CLI Agent 线程（4 个包装器：opencode/claude/codex/gemini）：单节点 run-25ae996f、2 波 3 节点 run-fb82f399 succeeded；整案 R1 run-1a9e8c24 门禁 4 轮未收敛 → 契约对齐后 R2 run-e445001c（WF-009）第 1 轮 succeeded（0 返工 · 97 分钟 · 15/15 AC · 门禁 PASS）"),
    ("Router 仍是静态壳", "baseline 默认 / risk_aware 仅在存在高风险任务时追加 P2.EXT；无动态路由、探索型节点沙盒"),
    ("V-Bench 与本次运行范围", "V-Bench v2.1 = 2 个独立产物（同一需求领域的两份实现）× 48 个缺陷 + 6 对照 + 第三评估轴 preflight（mini-shop 人工夹具 × 9 结构缺陷 + 4 对照）+ 三配置消融 + 公开数据集 JSON + 1 个真实 CLI 产物评估（非跨领域公开题库）；claude/codex/gemini 仅夹具回归；桌面 zip 仅启动/退出冒烟；本次运行未开启人工门禁/QA/安全评审"),
    ("参考基线与扩展边界", "三子系统移植自 ycwang-April/SE-TeamPrjoect@472cd7a；本地修复 75 文件 + 新增 56 文件，32 个 verify 门禁，逐文件 sha256 登记；扩展中心 89 插件 / 204 技能 / 15 脚手架 / 29 案例 / 36 API 预设为本地资产，无在线插件市场"),
]
for i, (t, d) in enumerate(items):
    x = ML + (i % 2) * 6.1
    y = 1.8 + (i // 2) * 1.55
    box(s, x, y, 5.95, 1.4, fill=AMBERBG, line=AMBERBG, radius=0.08)
    box(s, x, y, 0.08, 1.4, fill=AMBER, line=None, shape=MSO_SHAPE.RECTANGLE)
    text(s, x + 0.22, y + 0.1, 5.6, 0.3, [dict(text=t, size=14, bold=True, color=AMBER)])
    text(s, x + 0.22, y + 0.45, 5.6, 0.9, [dict(text=d, size=11, color=BODY, line_spacing=1.18)])

# ---------------------------------------------------------------------------
# 16 Next / thanks
# ---------------------------------------------------------------------------
s = new_slide()
box(s, 0, 0, SW, SH, fill=RGBColor(0x0B, 0x1B, 0x3A), line=None, shape=MSO_SHAPE.RECTANGLE)
box(s, 9.2, -1.4, 6.0, 6.0, fill=RGBColor(0x1D, 0x4E, 0xD8), line=None, shape=MSO_SHAPE.OVAL)
box(s, 10.8, 3.4, 4.2, 4.2, fill=RGBColor(0x25, 0x63, 0xEB), line=None, shape=MSO_SHAPE.OVAL)
text(s, 0.9, 1.0, 9.5, 0.6, [dict(text="下一步 · 演示", size=30, bold=True, color=WHITE)])
nexts = [
    ("① 现场演示（约 5 分钟）", "本地 npm start → 复杂案例一 → 产物体验（商品/订单/卖家中心/运营后台/浏览器门禁回放）"),
    ("② 原生 CLI Agent 线程与多 CLI", "OpenCode CLI 单节点 / 多波次 / 整案 R2（0 返工 · 97 分钟）全部 succeeded；claude/codex/gemini 包装器 + bpq engines 就绪；下一步：多 CLI 真跑与默认引擎切换"),
    ("③ 动态路由与探索型节点", "Router 从静态壳走向策略化；高风险任务自动追加扩展验证"),
    ("④ 扩展中心与更多案例", "扩展中心（89 插件 / 204 技能 / 15 脚手架 / 29 案例 / 36 API 预设）继续扩充并接入更多复杂案例"),
]
for i, (t, d) in enumerate(nexts):
    y = 1.95 + i * 0.95
    text(s, 0.95, y, 9.6, 0.4, [dict(text=t, size=17, bold=True, color=RGBColor(0xBF, 0xDB, 0xFE))])
    text(s, 0.95, y + 0.4, 9.6, 0.4, [dict(text=d, size=12.5, color=RGBColor(0xE2, 0xE8, 0xF0))])
text(s, 0.95, 6.1, 9.6, 0.7, [dict(text="谢谢！欢迎提问与批评", size=26, bold=True, color=WHITE)])
text(s, 0.95, 6.75, 9.6, 0.35, [dict(text="编排器 · A4 组 · 送审材料见仓库 送审/ 目录（PPT · 演示脚本 · 工程笔记 · 验收材料 · 贡献分配表）", size=11.5, color=RGBColor(0x93, 0xC5, 0xFD))])

prs.save(OUT)
print("saved", OUT, len(prs.slides._sldIdLst), "slides")
