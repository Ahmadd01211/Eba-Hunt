"""Conservative catalog identifiers for listing summaries and existing item-detail calls."""


def product_key(row: dict, variation_id: str | None) -> str | None:
    if variation_id != "0":
        return None
    epid = row.get("epid")
    if isinstance(epid, str) and epid.isascii() and epid.isdecimal() and len(epid) <= 20:
        return f"epid:{epid}"
    gtin = row.get("gtin")
    if not isinstance(gtin, str) or not gtin.isascii() or not gtin.isdecimal():
        return None
    if len(gtin) not in (8, 12, 13, 14) or not gtin.strip("0"):
        return None
    weighted_sum = sum(
        int(digit) * (3 if index % 2 else 1)
        for index, digit in enumerate(reversed(gtin))
    )
    return f"gtin:{gtin.zfill(14)}" if weighted_sum % 10 == 0 else None
