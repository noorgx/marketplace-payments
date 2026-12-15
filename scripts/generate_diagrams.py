"""Writes docs/diagrams/architecture.drawio (9 pages). Run: python scripts/generate_diagrams.py
Export: draw.io -x -f png -p <page, from 1> -o docs/diagrams/<n>.png docs/diagrams/architecture.drawio
"""

import pathlib
from xml.sax.saxutils import escape

OUT = pathlib.Path(__file__).resolve().parent.parent / "docs" / "diagrams" / "architecture.drawio"

# One color meaning on every page
OURS = "#1971C2"  # built in this repo
EXT = "#E8590C"  # outside systems and people's tools
DATA = "#2B8A3E"  # data stores, queues, caches
INFRA = "#495057"  # hosting, CI, network
RED = "#C92A2A"  # failure path
GREY = "#868E96"
FILL = {OURS: "#E7F5FF", EXT: "#FFF4E6", DATA: "#EBFBEE", INFRA: "#F1F3F5", RED: "#FFF5F5"}

# AWS architecture icon colors (official categories)
AWS_COMPUTE = "#ED7100"
AWS_DB = "#C925D1"
AWS_STORAGE = "#7AA116"
AWS_NET = "#8C4FFF"
AWS_SEC = "#DD344C"
AWS_MGMT = "#E7157B"
AWS_APP = "#E7157B"


class Page:
    def __init__(self, key, name, w=1500, h=900):
        self.key, self.name, self.w, self.h = key, name, w, h
        self.cells, self.n = [], 1

    def id(self):
        self.n += 1
        return f"{self.key}{self.n}"

    def add(self, style, value="", x=0, y=0, w=120, h=60, parent="1", edge=False, src=None, tgt=None, points=None):
        cid = self.id()
        a = f'id="{cid}" value="{escape(value, {chr(34): "&quot;"})}" style="{style}" parent="{parent}"'
        if edge:
            a += ' edge="1"' + (f' source="{src}"' if src else "") + (f' target="{tgt}"' if tgt else "")
            pts = ""
            if points:
                pts = '<Array as="points">' + "".join(f'<mxPoint x="{px}" y="{py}"/>' for px, py in points) + "</Array>"
            geo = f'<mxGeometry relative="1" as="geometry">{pts}</mxGeometry>'
        else:
            a += ' vertex="1"'
            geo = f'<mxGeometry x="{x}" y="{y}" width="{w}" height="{h}" as="geometry"/>'
        self.cells.append(f"<mxCell {a}>{geo}</mxCell>")
        return cid

    def title(self, text, sub=""):
        self.add("text;html=1;fontSize=20;fontStyle=1;align=left;verticalAlign=middle;", text, 40, 16, 1000, 32)
        if sub:
            self.add("text;html=1;fontSize=12;fontColor=#495057;align=left;verticalAlign=middle;", sub, 40, 46, 1300, 22)

    def box(self, label, x, y, w, h, color, bold=False, size=12):
        return self.add(
            f"rounded=1;arcSize=8;html=1;whiteSpace=wrap;fillColor={FILL.get(color, '#FFFFFF')};strokeColor={color};"
            f"strokeWidth=1.5;fontSize={size};{'fontStyle=1;' if bold else ''}",
            label, x, y, w, h,
        )

    def db(self, label, x, y, w=120, h=74, color=DATA):
        return self.add(
            f"shape=cylinder3;boundedLbl=1;backgroundOutline=1;size=10;html=1;whiteSpace=wrap;fillColor={FILL[color]};"
            f"strokeColor={color};strokeWidth=1.5;fontSize=11;",
            label, x, y, w, h,
        )

    def queue(self, label, x, y, w=150, h=48):
        return self.add(
            f"shape=mxgraph.basic.layered_rect;dx=8;html=1;whiteSpace=wrap;fillColor={FILL[DATA]};strokeColor={DATA};"
            "strokeWidth=1.5;fontSize=11;",
            label, x, y, w, h,
        )

    def redis(self, label, x, y, size=54):
        # Official Redis logo shape from the draw.io "mscae" / "cisco" set is not stable; use the AWS ElastiCache icon.
        return self.aws("elasticache_for_redis", label, x, y, AWS_DB, size)

    def group(self, label, x, y, w, h, color, dashed=True):
        return self.add(
            f"rounded=1;arcSize=3;html=1;fillColor=none;{'dashed=1;' if dashed else ''}strokeColor={color};strokeWidth=2;"
            f"verticalAlign=top;align=left;spacingLeft=10;spacingTop=4;fontStyle=1;fontColor={color};fontSize=12;",
            label, x, y, w, h,
        )

    def aws_group(self, kind, label, x, y, w, h, stroke, dashed=False):
        icons = {"cloud": "group_aws_cloud_alt", "region": "group_region", "vpc": "group_vpc2",
                 "public": "group_security_group", "private": "group_security_group", "az": None}
        icon = icons.get(kind)
        style = (
            f"points=[];outlineConnect=0;html=1;whiteSpace=wrap;fontSize=12;fontStyle=1;container=1;collapsible=0;"
            f"recursiveResize=0;shape=mxgraph.aws4.group;grIcon=mxgraph.aws4.{icon};strokeColor={stroke};fillColor=none;"
            f"verticalAlign=top;align=left;spacingLeft=30;fontColor={stroke};{'dashed=1;' if dashed else 'dashed=0;'}"
            if icon else
            f"rounded=0;html=1;fillColor=none;dashed=1;strokeColor={stroke};verticalAlign=top;align=center;fontColor={stroke};fontSize=12;fontStyle=1;"
        )
        return self.add(style, label, x, y, w, h)

    def aws(self, res, label, x, y, color, size=54):
        return self.add(
            f"sketch=0;outlineConnect=0;fontColor=#232F3E;gradientColor=none;fillColor={color};strokeColor=#ffffff;dashed=0;"
            f"verticalLabelPosition=bottom;verticalAlign=top;align=center;html=1;fontSize=11;fontStyle=0;aspect=fixed;"
            f"shape=mxgraph.aws4.resourceIcon;resIcon=mxgraph.aws4.{res};labelBackgroundColor=#FFFFFF;",
            label, x, y, size, size,
        )

    def person(self, label, x, y):
        return self.add(
            "shape=umlActor;verticalLabelPosition=bottom;verticalAlign=top;html=1;outlineConnect=0;fontSize=12;"
            "strokeColor=#343A40;fillColor=#FFFFFF;",
            label, x, y, 30, 56,
        )

    def arrow(self, s, t, label="", color=GREY, dashed=False, points=None, both=False):
        return self.add(
            f"edgeStyle=orthogonalEdgeStyle;rounded=1;html=1;endArrow=block;endFill=1;strokeColor={color};strokeWidth=1.5;"
            f"fontSize=10;labelBackgroundColor=#FFFFFF;{'dashed=1;' if dashed else ''}{'startArrow=block;startFill=1;' if both else ''}",
            label, edge=True, src=s, tgt=t, points=points,
        )

    def line(self, s, t, label=""):
        return self.add(f"endArrow=none;html=1;strokeColor={GREY};fontSize=10;labelBackgroundColor=#FFFFFF;", label, edge=True, src=s, tgt=t)

    def text(self, label, x, y, w=300, h=24, size=11, bold=False, color="#212529", align="left"):
        return self.add(
            f"text;html=1;whiteSpace=wrap;align={align};verticalAlign=middle;fontSize={size};fontColor={color};"
            f"{'fontStyle=1;' if bold else ''}",
            label, x, y, w, h,
        )

    def legend(self, x, y):
        self.text("Legend", x, y, 120, 20, 12, True)
        for i, (c, t) in enumerate([(OURS, "Built in this repo"), (EXT, "Outside system / user tool"),
                                    (DATA, "Data store / queue / cache"), (INFRA, "Hosting / CI / network"),
                                    (RED, "Failure path")]):
            self.add(f"rounded=1;html=1;fillColor={FILL[c]};strokeColor={c};strokeWidth=1.5;", "", x, y + 26 + i * 22, 16, 14)
            self.text(t, x + 24, y + 21 + i * 22, 190, 22, 11)

    def table(self, title, fields, x, y, color=DATA, w=240):
        h = 26 + 16 * len(fields)
        cid = self.add(
            f"swimlane;fontStyle=1;startSize=26;fillColor={FILL.get(color, '#fff')};strokeColor={color};html=1;fontSize=12;",
            title, x, y, w, h,
        )
        self.add("text;html=1;align=left;verticalAlign=top;spacingLeft=6;fontSize=10;whiteSpace=wrap;",
                 "<br>".join(fields), 0, 26, w, h - 26, parent=cid)
        return cid

    def az(self, path, label, x, y, size=50):
        return self.add(
            f"image;aspect=fixed;html=1;points=[];align=center;fontSize=11;image=img/lib/azure2/{path}.svg;"
            "verticalLabelPosition=bottom;verticalAlign=top;labelBackgroundColor=#FFFFFF;",
            label, x, y, size, size,
        )

    def phone(self, label, x, y, color=OURS):
        return self.add(
            f"shape=mxgraph.android.phone2;strokeWidth=2;html=1;fillColor={FILL[color]};strokeColor={color};"
            "verticalLabelPosition=bottom;verticalAlign=top;fontSize=11;whiteSpace=wrap;",
            label, x, y, 50, 90,
        )

    def state(self, label, x, y, color=OURS, w=150, h=50):
        return self.add(
            f"rounded=1;arcSize=30;html=1;whiteSpace=wrap;fillColor={FILL[color]};strokeColor={color};fontSize=11;",
            label, x, y, w, h,
        )

    def dot(self, x, y):
        return self.add("ellipse;html=1;fillColor=#212529;strokeColor=none;", "", x, y, 20, 20)

    def xml(self):
        edges = [c for c in self.cells if 'edge="1"' in c]
        others = [c for c in self.cells if 'edge="1"' not in c]
        body = '<mxCell id="0"/><mxCell id="1" parent="0"/>' + "".join(edges + others)
        return (
            f'<diagram id="{self.key}" name="{escape(self.name)}"><mxGraphModel dx="{self.w}" dy="{self.h}" grid="1" gridSize="10" '
            f'guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="{self.w}" '
            f'pageHeight="{self.h}" math="0" shadow="0"><root>{body}</root></mxGraphModel></diagram>'
        )


pages = []


def msg(p, xs, a, b, label, y, color="#212529"):
    p.add(f"endArrow=block;endFill=1;html=1;strokeColor={color};fontSize=10;labelBackgroundColor=#FFFFFF;fontColor={color};", label, edge=True)
    p.cells[-1] = p.cells[-1].replace('<mxGeometry relative="1" as="geometry"></mxGeometry>',
        f'<mxGeometry relative="1" as="geometry"><mxPoint x="{xs[a]}" y="{y}" as="sourcePoint"/><mxPoint x="{xs[b]}" y="{y}" as="targetPoint"/></mxGeometry>')


def lifelines(p, cols, top=90, gap=270, x0=60, height=780):
    xs = []
    for i, (n, c) in enumerate(cols):
        x = x0 + i * gap
        xs.append(x + 90)
        p.box(f"<b>{n}</b>", x, top, 180, 40, c)
        p.add(f"line;strokeWidth=1;direction=south;html=1;dashed=1;strokeColor={GREY};", "", x + 89, top + 40, 2, height)
    return xs


# ---------- 1. Context ----------
p = Page("ctx", "1 System context", 1450, 720)
p.title("System context (C4 level 1)", "A marketplace that takes the payment and pays each maker after delivery")
buyer = p.person("Buyers", 60, 170)
seller = p.person("Makers (sellers)", 60, 450)
ops = p.person("Ops", 1260, 470)
app = p.box("<b>Makers Market</b><br>Next.js 16 on Vercel + Supabase<br>orders, payouts, ledger", 400, 290, 320, 100, OURS)
stripe = p.box("<b>Stripe</b><br>Checkout, Tax, Connect (Accounts v2),<br>transfers, refunds, disputes", 860, 150, 320, 70, EXT)
bank = p.box("<b>Card networks and banks</b><br>disputes, payouts to sellers", 860, 470, 320, 60, EXT)
p.arrow(buyer, app, "shop, pay, confirm delivery")
p.arrow(seller, app, "list, ship, refund")
p.arrow(app, stripe, "Checkout sessions, transfers, reversals, refunds", points=[(560, 185)])
p.arrow(stripe, app, "signed webhooks (v1 snapshot, v2 thin)", dashed=True, points=[(1020, 340)])
p.arrow(stripe, bank, "", dashed=True)
p.arrow(seller, stripe, "onboarding (Stripe-hosted)", dashed=True, points=[(140, 120), (1020, 120)])
p.arrow(ops, app, "ledger, dead letters, disputes", points=[(1300, 340)])
p.legend(1180, 150)
pages.append(p)

# ---------- 2. Containers ----------
p = Page("cnt", "2 Containers", 1650, 880)
p.title("Containers (C4 level 2)", "No extra servers: the worker runs after each webhook and on a 1-minute cron")
web = p.box("<b>Next.js app</b> (Vercel)<br>pages, server actions, shadcn/ui (Base UI)", 420, 120, 340, 70, OURS)
hooks = p.box("<b>Webhook routes</b><br>/api/stripe/webhook, /webhook-v2<br>verify, store once, queue", 420, 260, 340, 80, OURS)
worker = p.box("<b>Worker</b><br>after() on each webhook + Vercel Cron<br>pgmq read, retries, DLQ; payouts due", 420, 420, 340, 80, OURS)
p.group("Supabase", 860, 90, 520, 720, INFRA)
auth = p.box("<b>Auth</b> (email + password)", 900, 130, 220, 50, INFRA)
pg = p.db("Postgres 17<br>orders, seller_orders, ledger,<br>stripe_events, RLS", 960, 260, 260, 130)
q = p.queue("pgmq: stripe_events", 900, 470, 200)
dlq = p.queue("pgmq: stripe_events_dlq", 1140, 470, 220)
stripe = p.box("<b>Stripe API</b><br>(simulator locally and in CI)", 60, 260, 260, 60, EXT)
p.arrow(web, auth, "session", points=[(1010, 155)])
p.arrow(web, pg, "reads as the user (RLS)", points=[(840, 155), (840, 300)])
p.arrow(stripe, hooks, "events", dashed=True)
p.arrow(hooks, pg, "insert ... on conflict do nothing")
p.arrow(hooks, q, "pgmq.send in the same statement", points=[(800, 320), (800, 495)])
p.arrow(q, worker, "read, vt 30 s", points=[(1000, 560), (590, 560)])
p.arrow(q, dlq, "after 5 reads")
p.arrow(worker, stripe, "transfers, reversals, refunds", points=[(190, 460)])
p.legend(60, 600)
pages.append(p)

# ---------- 3. Deployment ----------
p = Page("dep", "3 Deployment", 1500, 760)
p.title("Deployment: Vercel + Supabase (Terraform in deploy/terraform)", "Not applied in this showcase: validated in CI")
p.group("Vercel", 60, 100, 560, 560, INFRA)
p.box("Edge network + Next.js functions<br>(pages, server actions, webhooks)", 100, 150, 480, 70, OURS)
p.box("Vercel Cron: /api/cron/worker every minute<br>(Bearer CRON_SECRET)", 100, 270, 480, 60, OURS)
p.box("Env: DATABASE_URL (pooler), STRIPE_*,<br>CRON_SECRET (sensitive)", 100, 380, 480, 60, INFRA)
p.group("Supabase (eu-west-2)", 700, 100, 560, 560, INFRA)
p.db("Postgres 17 + pgmq<br>(Supavisor pooler :6543)", 760, 160, 260, 110)
p.box("Auth", 1060, 170, 160, 50, INFRA)
p.box("Daily backups, PITR (Pro)", 760, 330, 260, 50, INFRA)
p.box("<b>Stripe</b><br>webhook endpoints x2", 1300, 160, 180, 70, EXT)
p.text("Release: supabase db push (migrations), then Vercel deploy from main.", 100, 690, 900, 22, 11)
pages.append(p)

# ---------- 4. Data flow ----------
p = Page("flow", "4 Data flow", 1650, 700)
p.title("Money flow: one payment, held per maker, released at delivery", "Separate charges and transfers; tax withheld because the marketplace is liable")
steps = [("Basket from 3 makers", EXT), ("Checkout session<br>transfer_group=order_id<br>automatic_tax liability=self", OURS), ("Card payment<br>on the platform", EXT),
         ("checkout.session.completed<br>stored once, queued", DATA), ("Split per maker<br>fee 10%, VAT withheld", OURS), ("Ledger posting<br>sums to zero", DATA)]
prev = None
for i, (label, color) in enumerate(steps):
    x = 40 + i * 265
    b = p.db(label, x, 140, 230, 100) if color == DATA else p.box(label, x, 150, 230, 80, color)
    if prev:
        p.arrow(prev, b, "")
    prev = b
held = p.box("Held: paid / shipped<br>(release_after = shipped + 14 d)", 300, 400, 300, 70, OURS)
deliv = p.box("Buyer confirms delivery<br>or release time passes", 680, 400, 280, 70, OURS)
tr = p.box("POST /v1/transfers<br>source_transaction = charge<br>key transfer-{so}-{attempt}", 1040, 400, 300, 80, OURS)
p.arrow(prev, held, "", points=[(1440, 330), (450, 330)])
p.arrow(held, deliv, "")
p.arrow(deliv, tr, "")
p.text("Refund: reverse the maker's share first if paid, then refund. Dispute: hold, or claw back the transfer.", 300, 540, 1100, 22, 11, color="#C92A2A")
pages.append(p)

# ---------- 5. Sequence ----------
p = Page("seq", "5 Sequence", 1650, 980)
p.title("Sequence: refund after payout, with the failure paths", "Claim, then Stripe calls keyed by the refund row, then finish")
cols = [("Seller", EXT), ("Next.js action", OURS), ("Postgres", DATA), ("Stripe", EXT), ("Worker", OURS)]
xs = lifelines(p, cols, top=90, gap=300, x0=60, height=840)
y = 170
for a, b, label, c in [
    (0, 1, "Refund 24.00", "#212529"), (1, 2, "lock seller order, split (tax, fee, seller)", "#212529"), (1, 2, "insert refund (pending), reserve totals, commit", "#212529"),
    (1, 3, "POST /v1/transfers/{tr}/reversals 18.00 (key reversal-{id})", "#212529"), (3, 1, "trr_...", GREY), (1, 3, "POST /v1/refunds 24.00 (key refund-{id})", "#212529"),
    (3, 1, "network error", "#C92A2A"),
]:
    msg(p, xs, a, b, label, y, c)
    y += 52
p.text("Stays pending: the reversal id is saved, no second reversal can happen", xs[1] - 60, y - 30, 520, 20, 10, color="#C92A2A")
y += 20
for a, b, label, c in [(4, 2, "resumePendingRefunds(): pending > 30 s", "#212529"), (4, 3, "POST /v1/refunds (same key)", "#212529"), (3, 4, "re_... succeeded", GREY),
                       (4, 2, "refund succeeded, ledger posting (refunds +24, seller_transfers -18, fees -2, tax -4)", "#212529")]:
    msg(p, xs, a, b, label, y, c)
    y += 52
p.text("Stripe refuses (balance_insufficient): the reservation is given back and the seller sees why.", 60, y + 10, 1100, 22, 11, color="#C92A2A")
pages.append(p)

# ---------- 6. Use cases ----------
p = Page("uc", "6 Use cases", 1450, 800)
p.title("Use cases", "")
b = p.person("Buyer", 60, 160)
s = p.person("Maker", 60, 480)
o = p.person("Ops", 1300, 160)
st = p.person("Stripe", 1300, 480)
p.group("Makers Market", 300, 90, 860, 680, OURS)
cases = [("Buy from several makers in one checkout", b), ("Confirm delivery", b), ("Open a shop", s), ("Onboard with Stripe (hosted)", s),
         ("List products", s), ("Ship with tracking", s), ("Refund part or all", s), ("Check the ledger and disputes", o), ("Replay a dead letter", o),
         ("Report payments, refunds, disputes (webhooks)", st)]
for i, (c, actor) in enumerate(cases):
    e = p.add(f"ellipse;whiteSpace=wrap;html=1;fillColor=#E7F5FF;strokeColor={OURS};fontSize=11;", c, 430, 115 + i * 63, 600, 46)
    p.line(actor, e)
pages.append(p)

# ---------- 7. Modules ----------
p = Page("mod", "7 Modules", 1600, 820)
p.title("Modules", "web/src: domain is pure (unit tests); server holds every money change; app is UI only")
dom = p.table("domain (pure)", ["money.ts: splitOrder (fee half up, tax withheld)", "refund.ts: refundSplit on running totals"], 60, 130, OURS, 380)
srv = p.table("server", ["checkout.ts: reserve stock, order, Checkout session", "payments.ts: paid, split, ledger", "payouts.ts: ship, deliver, release (transfers)",
                         "refunds.ts: claim, Stripe, finish, resume", "disputes.ts: hold, claw back, won / lost", "sellers.ts: Accounts v2, onboarding",
                         "events.ts + webhook.ts: inbox, dispatch", "worker.ts: pgmq, retries, DLQ", "ledger.ts: balanced postings"], 560, 130, OURS, 420)
lib = p.table("lib", ["db.ts (postgres, transactions)", "stripe.ts (SDK, simulator host)", "supabase (SSR, RLS reads)", "env.ts (zod)"], 1100, 130, OURS, 380)
ui = p.table("app (UI)", ["shop, cart, orders", "seller dashboard", "admin", "routes: webhooks, cron, onboarding"], 560, 500, OURS, 420)
sim = p.table("sim/ (Stripe simulator)", ["v2 accounts, Checkout, transfers", "spec templates, signed events", "contract-tested vs Stripe OpenAPI"], 60, 500, INFRA, 380)
p.arrow(srv, dom, "")
p.arrow(srv, lib, "")
p.arrow(ui, srv, "server actions")
pages.append(p)

# ---------- 8. ERD ----------
p = Page("erd", "8 ERD", 1650, 900)
p.title("Data model (Postgres 17, Supabase)", "Integer cents; constraints and RLS in the database")
users = p.table("auth.users", ["id PK", "email"], 60, 130)
prof = p.table("profiles", ["user_id PK FK", "display_name", "is_admin"], 60, 300)
sel = p.table("sellers", ["id PK", "user_id UNIQUE FK", "stripe_account_id UNIQUE", "status CHECK (pending, active, restricted)"], 380, 130, w=300)
prod = p.table("products", ["id PK", "seller_id FK", "price_cents CHECK > 0, shipping_cents", "tax_code, stock CHECK >= 0"], 380, 360, w=300)
ordr = p.table("orders", ["id PK", "buyer_id FK", "status CHECK", "total_cents, tax_cents", "checkout_session_id, payment_intent_id,", "charge_id (all UNIQUE)"], 780, 130, w=300)
so = p.table("seller_orders", ["id PK", "order_id FK, seller_id FK, UNIQUE (order, seller)", "status CHECK", "subtotal, shipping, tax, fee, payout", "refunded (+ tax, fee, seller) totals",
                               "release_after, hold_reason", "transfer_id UNIQUE, payout_attempt"], 780, 360, w=320)
items = p.table("order_items", ["id PK", "order_id FK, seller_order_id FK", "product_id FK", "unit_cents, quantity, tax_cents"], 380, 620, w=300)
ref = p.table("refunds", ["id PK", "seller_order_id FK", "amount, tax, fee, seller cents", "stripe_refund_id, reversal_id UNIQUE", "status, error"], 1180, 360, w=300)
disp = p.table("disputes", ["id PK", "order_id FK", "stripe_dispute_id UNIQUE", "status, reversal_ids[]"], 1180, 130, w=300)
led = p.table("ledger_entries", ["id PK", "posting_id, account CHECK", "order_id FK, seller_order_id FK", "amount_cents (signed)", "UNIQUE (posting, account, seller order)"], 780, 650, w=320)
ev = p.table("stripe_events", ["id PK (Stripe event id)", "type, account, payload", "processed_at, attempts, last_error"], 1180, 640, w=300)
for a, b2 in [(prof, users), (sel, users), (prod, sel), (so, ordr), (ref, so), (disp, ordr), (led, so)]:
    p.arrow(a, b2, "")
p.arrow(ordr, users, "", points=[(930, 110), (180, 110)])
p.arrow(so, sel, "", points=[(800, 320), (620, 320)])
p.arrow(items, so, "", points=[(730, 660), (730, 470)])
pages.append(p)

# ---------- 9. State machines ----------
p = Page("st", "9 State machines", 1650, 640)
p.title("Seller order states", "A payout leaves only from shipped/delivered, after release_after, with no hold; one transfer per attempt")
pp = p.state("pending payment", 60, 240, INFRA)
paid = p.state("paid", 300, 240)
shp = p.state("shipped", 540, 240)
dl = p.state("delivered", 780, 240)
po = p.state("paid out", 1020, 240, DATA)
rf = p.state("refunded", 780, 420, INFRA)
dsp = p.state("disputed (lost)", 1260, 420, EXT)
ex = p.state("expired", 60, 420, INFRA)
p.arrow(pp, paid, "checkout completed")
p.arrow(pp, ex, "session expired: restock")
p.arrow(paid, shp, "tracking number")
p.arrow(shp, dl, "buyer confirms")
p.arrow(dl, po, "transfer")
p.arrow(shp, po, "release time passed", points=[(615, 180), (1095, 180)])
p.arrow(paid, rf, "full refund", points=[(375, 445)])
p.arrow(po, rf, "full refund (reversal first)", points=[(1150, 445)])
p.arrow(po, dl, "dispute: transfer clawed back, attempt + 1", points=[(1095, 330), (855, 330)])
p.arrow(dl, dsp, "dispute lost", points=[(855, 380), (1335, 380)])
p.text("hold_reason (dispute open) blocks payouts and refunds in any state; a won dispute clears it.", 60, 540, 1000, 22, 11)
p.legend(1300, 100)
pages.append(p)

OUT.parent.mkdir(parents=True, exist_ok=True)
OUT.write_text('<mxfile host="generate_diagrams.py">' + "".join(pg.xml() for pg in pages) + "</mxfile>\n", encoding="utf-8")
print(f"wrote {OUT} ({len(pages)} pages)")
