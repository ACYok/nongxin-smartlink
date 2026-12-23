def is_percent_value(value):
    return 0 <= float(value) <= 100


def clamp_percent_float(value):
    return max(0.0, min(100.0, float(value)))


def clamp_percent_int(value):
    return max(0, min(100, int(value)))
