from datetime import datetime


def format_dt(value):
    return value.strftime("%Y-%m-%d %H:%M:%S") if value else None


def parse_dt(value):
    if not value:
        return None

    normalized = value.strip().replace("T", " ")
    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%d"):
        try:
            return datetime.strptime(normalized, fmt)
        except ValueError:
            continue
    return None
