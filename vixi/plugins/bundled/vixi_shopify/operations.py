"""Read a GraphQL document just enough to gate it: operation type and root fields; risk of a write.

No GraphQL library: a small scanner that skips strings, block strings and comments, takes the one
operation in the document, and lists the field names at its top level (aliases resolved). A document
it cannot read with certainty is treated as a write, so the user is asked.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any

_NAME = re.compile(r"[_A-Za-z][_0-9A-Za-z]*")

# Writes that move money or cannot be undone: always shown as HIGH risk in the approval prompt.
MONEY = frozenset({
    "orderCapture", "orderMarkAsPaid", "orderCreateManualPayment", "orderCreateMandatePayment", "transactionVoid",
    "refundCreate", "returnRefund", "returnProcess", "draftOrderComplete", "giftCardCreate", "giftCardCredit",
    "giftCardDebit", "giftCardDeactivate", "giftCardUpdate", "storeCreditAccountCredit", "storeCreditAccountDebit",
    "orderEditCommit",
})
DESTRUCTIVE = frozenset({
    "productDelete", "productVariantsBulkDelete", "productSet", "collectionDelete", "metaobjectBulkDelete",
    "customerDelete", "customerMerge", "customerRequestDataErasure", "orderCancel", "orderDelete",
    "discountCodeDelete", "discountCodeBulkDelete", "discountAutomaticDelete", "discountAutomaticBulkDelete",
    "locationDelete", "locationDeactivate", "marketDelete", "themeDelete", "bulkOperationRunMutation",
    "delegateAccessTokenCreate", "appUninstall", "appRevokeAccessScopes", "webhookSubscriptionDelete",
    "fileDelete", "pageDelete", "articleDelete", "blogDelete", "menuDelete", "urlRedirectDelete",
})
CUSTOMER_FACING = frozenset({
    "customerSendAccountInviteEmail", "draftOrderInvoiceSend", "orderInvoiceSend", "fulfillmentCreate",
    "fulfillmentCreateV2", "fulfillmentTrackingInfoUpdate", "fulfillmentTrackingInfoUpdateV2",
    "customerEmailMarketingConsentUpdate", "customerSmsMarketingConsentUpdate",
})


class DocumentError(ValueError):
    pass


@dataclass
class Operation:
    kind: str                     # query | mutation | subscription
    name: str = ""
    fields: list[str] = field(default_factory=list)

    @property
    def risk(self) -> str:
        if self.kind != "mutation":
            return "read"
        if any(f in MONEY or f in DESTRUCTIVE for f in self.fields):
            return "high"
        if any(f in CUSTOMER_FACING for f in self.fields):
            return "customer-facing"
        return "change"


def _tokens(document: str) -> list[str]:
    out: list[str] = []
    i, n = 0, len(document)
    while i < n:
        ch = document[i]
        if ch in " \t\r\n,\ufeff":
            i += 1
        elif ch == "#":
            while i < n and document[i] not in "\r\n":
                i += 1
        elif document.startswith('"""', i):
            end = document.find('"""', i + 3)
            if end < 0:
                raise DocumentError("unterminated block string")
            out.append('"'); i = end + 3
        elif ch == '"':
            i += 1
            while i < n and document[i] != '"':
                i += 2 if document[i] == "\\" else 1
            if i >= n:
                raise DocumentError("unterminated string")
            out.append('"'); i += 1
        elif document.startswith("...", i):
            out.append("..."); i += 3
        elif ch in "{}()[]:=@$!|&":
            out.append(ch); i += 1
        else:
            m = _NAME.match(document, i)
            if m:
                out.append(m.group()); i = m.end()
            else:  # numbers and anything else: one opaque token
                j = i + 1
                while j < n and document[j] not in " \t\r\n,{}()[]:=@$!\"#":
                    j += 1
                out.append(document[i:j]); i = j
    return out


def parse(document: str) -> Operation:
    toks = _tokens(document)
    if not toks:
        raise DocumentError("empty document")
    ops: list[Operation] = []
    i = 0
    while i < len(toks):
        tok = toks[i]
        if tok == "fragment":
            i = _skip_block(toks, toks.index("{", i))
            continue
        if tok == "{":
            op = Operation("query")
        elif tok in ("query", "mutation", "subscription"):
            op = Operation(tok)
            i += 1
            if i < len(toks) and _NAME.fullmatch(toks[i]):
                op.name = toks[i]
            try:
                i = toks.index("{", i)
            except ValueError:
                raise DocumentError("operation has no selection set") from None
        else:
            raise DocumentError(f"unexpected {tok!r} at the top of the document")
        end = _skip_block(toks, i)
        op.fields = _root_fields(toks[i + 1:end - 1])
        ops.append(op)
        i = end
    if len(ops) != 1:
        raise DocumentError("send exactly one operation per call")
    return ops[0]


def _skip_block(toks: list[str], start: int) -> int:
    depth = 0
    for j in range(start, len(toks)):
        if toks[j] == "{":
            depth += 1
        elif toks[j] == "}":
            depth -= 1
            if depth == 0:
                return j + 1
    raise DocumentError("unbalanced braces")


def _root_fields(body: list[str]) -> list[str]:
    fields, depth_brace, depth_paren, i = [], 0, 0, 0
    while i < len(body):
        tok = body[i]
        if tok == "{":
            depth_brace += 1
        elif tok == "}":
            depth_brace -= 1
        elif tok == "(":
            depth_paren += 1
        elif tok == ")":
            depth_paren -= 1
        elif depth_brace == 0 and depth_paren == 0:
            if tok == "...":
                raise DocumentError("fragment spreads at the top level are not supported; inline the fields")
            if tok == "@":
                i += 2
                continue
            if _NAME.fullmatch(tok):
                if i + 1 < len(body) and body[i + 1] == ":":   # alias: real name follows
                    i += 2
                    tok = body[i]
                fields.append(tok)
        i += 1
    return fields


def describe(op: Operation, variables: dict[str, Any] | None, reason: str, shop: str) -> tuple[str, str]:
    """Approval prompt text for a write."""
    names = ", ".join(op.fields) or "unknown change"
    title = f"Change {shop}: {names}"
    lines = [f"Why: {reason}", f"Shopify operation: {names}"]
    if op.risk == "high":
        lines.append("Risk: HIGH — moves money or deletes data that cannot be restored.")
    elif op.risk == "customer-facing":
        lines.append("Risk: customers will see or receive this (email, fulfillment, consent).")
    if variables:
        import json
        text = json.dumps(variables, ensure_ascii=False, sort_keys=True)
        lines.append("Values: " + (text if len(text) <= 1500 else text[:1500] + " … (truncated)"))
    lines.append("Approve only if this change is what you want in your store.")
    return title[:200], "\n".join(lines)
