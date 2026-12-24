from datetime import datetime, timedelta

from sqlalchemy import func

from extensions import db
from models import AlertEvent, SensorData


def shift_months(value, months):
    index = value.year * 12 + (value.month - 1) + months
    year, month = divmod(index, 12)
    return datetime(year, month + 1, 1)


def default_range(granularity, now=None):
    now = now or datetime.now()
    if granularity == "month":
        start = shift_months(
            now.replace(day=1, hour=0, minute=0, second=0, microsecond=0), -5
        )
        return start, now
    start = (now - timedelta(days=6)).replace(hour=0, minute=0, second=0, microsecond=0)
    return start, now


def period_expression(column, granularity):
    if granularity == "month":
        return func.date_format(column, "%Y-%m")
    return func.date(column)


def _metric(avg_value, min_value, max_value):
    if avg_value is None:
        return None
    return {
        "avg": round(float(avg_value), 2),
        "min": round(float(min_value), 2),
        "max": round(float(max_value), 2),
    }


def build_report(device_id=None, granularity="day", start_time=None, end_time=None, device_ids=None):
    if start_time is None or end_time is None:
        default_start, default_end = default_range(granularity)
        start_time = start_time or default_start
        end_time = end_time or default_end

    sensor_bucket = period_expression(SensorData.server_time, granularity)
    sensor_query = db.session.query(
        sensor_bucket.label("period"),
        func.count(SensorData.id).label("sample_count"),
        func.avg(SensorData.soil_humidity).label("soil_avg"),
        func.min(SensorData.soil_humidity).label("soil_min"),
        func.max(SensorData.soil_humidity).label("soil_max"),
        func.avg(SensorData.env_temperature).label("temp_avg"),
        func.min(SensorData.env_temperature).label("temp_min"),
        func.max(SensorData.env_temperature).label("temp_max"),
        func.avg(SensorData.env_humidity).label("hum_avg"),
        func.min(SensorData.env_humidity).label("hum_min"),
        func.max(SensorData.env_humidity).label("hum_max"),
        func.avg(SensorData.brightness).label("bright_avg"),
        func.min(SensorData.brightness).label("bright_min"),
        func.max(SensorData.brightness).label("bright_max"),
        func.avg(SensorData.co2_ppm).label("co2_avg"),
        func.min(SensorData.co2_ppm).label("co2_min"),
        func.max(SensorData.co2_ppm).label("co2_max"),
    ).filter(
        SensorData.server_time >= start_time,
        SensorData.server_time <= end_time,
    )
    if device_id:
        sensor_query = sensor_query.filter(SensorData.device_id == device_id)
    elif device_ids is not None:
        sensor_query = sensor_query.filter(SensorData.device_id.in_(device_ids))
    sensor_rows = sensor_query.group_by(sensor_bucket).all()

    alert_bucket = period_expression(AlertEvent.started_at, granularity)
    alert_query = db.session.query(
        alert_bucket.label("period"),
        func.count(AlertEvent.id).label("alert_count"),
    ).filter(
        AlertEvent.started_at >= start_time,
        AlertEvent.started_at <= end_time,
    )
    if device_id:
        alert_query = alert_query.filter(AlertEvent.device_id == device_id)
    elif device_ids is not None:
        alert_query = alert_query.filter(AlertEvent.device_id.in_(device_ids))
    alert_rows = alert_query.group_by(alert_bucket).all()

    buckets = {}
    for row in sensor_rows:
        period = str(row.period)
        buckets[period] = {
            "period": period,
            "sample_count": int(row.sample_count or 0),
            "soil_humidity": _metric(row.soil_avg, row.soil_min, row.soil_max),
            "env_temperature": _metric(row.temp_avg, row.temp_min, row.temp_max),
            "env_humidity": _metric(row.hum_avg, row.hum_min, row.hum_max),
            "brightness": _metric(row.bright_avg, row.bright_min, row.bright_max),
            "co2_ppm": _metric(row.co2_avg, row.co2_min, row.co2_max),
            "alert_count": 0,
        }

    for row in alert_rows:
        period = str(row.period)
        bucket = buckets.setdefault(
            period,
            {
                "period": period,
                "sample_count": 0,
                "soil_humidity": None,
                "env_temperature": None,
                "env_humidity": None,
                "brightness": None,
                "co2_ppm": None,
                "alert_count": 0,
            },
        )
        bucket["alert_count"] = int(row.alert_count or 0)

    return {
        "granularity": granularity,
        "start_time": start_time,
        "end_time": end_time,
        "rows": sorted(buckets.values(), key=lambda item: item["period"]),
    }
