from datetime import datetime, timedelta

from sqlalchemy import func

from extensions import db
from models import Device, SensorData, Threshold
from .serializers import serialize_sensor_row
from .time_utils import format_dt


GRANULARITY_SECONDS = {"1m": 60, "10m": 600, "1h": 3600, "1d": 86400}
AUTO_TARGET_POINTS = 600
RAW_SAMPLE_SECONDS = 5
_AUTO_LADDER = (60, 600, 3600, 86400)


def resolve_granularity(mode, span_seconds):
    if mode == "auto":
        if span_seconds <= AUTO_TARGET_POINTS * RAW_SAMPLE_SECONDS:
            return None
        for seconds in _AUTO_LADDER:
            if span_seconds / seconds <= AUTO_TARGET_POINTS:
                return seconds
        return _AUTO_LADDER[-1]
    return GRANULARITY_SECONDS.get(mode)


def granularity_label(seconds):
    if seconds is None:
        return "raw"
    for label, value in GRANULARITY_SECONDS.items():
        if value == seconds:
            return label
    return str(seconds)


def build_sensor_query(device_id=None, device_ids=None):
    query = SensorData.query
    if device_id:
        query = query.filter(SensorData.device_id == device_id)
    elif device_ids is not None:
        query = query.filter(SensorData.device_id.in_(device_ids))
    return query


def apply_time_filters(query, hours=None, start_time=None, end_time=None):
    if hours and hours > 0:
        query = query.filter(SensorData.server_time >= datetime.now() - timedelta(hours=hours))
    if start_time:
        query = query.filter(SensorData.server_time >= start_time)
    if end_time:
        query = query.filter(SensorData.server_time <= end_time)
    return query


def get_latest_threshold(device_id=None):
    if device_id:
        threshold = (
            Threshold.query.filter_by(device_id=device_id)
            .order_by(Threshold.id.desc())
            .first()
        )
        if threshold:
            return threshold
    return Threshold.query.filter(Threshold.device_id.is_(None)).order_by(Threshold.id.desc()).first()


def get_or_create_device(device_id):
    device = Device.query.filter_by(device_id=device_id).first()
    if device:
        return device

    now = datetime.now()
    device = Device(
        device_id=device_id,
        display_name=device_id,
        location="",
        note="",
        enabled=True,
        created_at=now,
        updated_at=now,
    )
    db.session.add(device)
    return device


def get_device_record(device_id):
    return Device.query.filter_by(device_id=device_id).first()


def _bucket_expression(column, seconds):
    # 按天桶用本地日期对齐；epoch 取整会落到 UTC 零点（东八区显示 08:00）
    if seconds >= 86400:
        return func.timestamp(func.date(column)).label("bucket")
    return func.from_unixtime(func.floor(func.unix_timestamp(column) / seconds) * seconds).label("bucket")


def build_history_rows(
    device_id=None,
    hours=None,
    start_time=None,
    end_time=None,
    granularity="raw",
    limit=200,
    device_ids=None,
):
    base_query = apply_time_filters(
        build_sensor_query(device_id, device_ids=device_ids),
        hours=hours,
        start_time=start_time,
        end_time=end_time,
    )

    span_seconds = 0
    if granularity == "auto":
        bounds = base_query.with_entities(
            func.min(SensorData.server_time), func.max(SensorData.server_time)
        ).first()
        if bounds and bounds[0] and bounds[1]:
            span_seconds = (bounds[1] - bounds[0]).total_seconds()

    bucket_seconds = resolve_granularity(granularity, span_seconds)
    if bucket_seconds is None:
        history_list = base_query.order_by(SensorData.server_time.desc()).limit(limit).all()
        return [serialize_sensor_row(item) for item in reversed(history_list)], "raw"

    bucket = _bucket_expression(SensorData.server_time, bucket_seconds)
    aggregated = (
        base_query.with_entities(
            bucket,
            func.count(SensorData.id).label("sample_count"),
            func.avg(SensorData.soil_humidity).label("soil_humidity"),
            func.avg(SensorData.env_temperature).label("env_temperature"),
            func.avg(SensorData.env_humidity).label("env_humidity"),
            func.avg(SensorData.brightness).label("brightness"),
            func.avg(SensorData.co2_ppm).label("co2_ppm"),
        )
        .group_by(bucket)
        .order_by(bucket.asc())
        .limit(2000)
        .all()
    )

    def average(value):
        return round(float(value), 2) if value is not None else None

    rows = [
        {
            "server_time": format_dt(item.bucket),
            "timestamp": int(item.bucket.timestamp()),
            "device_id": device_id,
            "soil_humidity": average(item.soil_humidity),
            "env_temperature": average(item.env_temperature),
            "env_humidity": average(item.env_humidity),
            "brightness": average(item.brightness),
            "co2_ppm": average(item.co2_ppm),
            "sample_count": int(item.sample_count or 0),
        }
        for item in aggregated
    ]
    return rows, granularity_label(bucket_seconds)


def get_sensor_summary(device_id=None, hours=None, start_time=None, end_time=None, device_ids=None):
    base_query = build_sensor_query(device_id, device_ids=device_ids)
    base_query = apply_time_filters(base_query, hours=hours, start_time=start_time, end_time=end_time)

    aggregates = (
        base_query.with_entities(
            func.count(SensorData.id),
            func.avg(SensorData.soil_humidity),
            func.min(SensorData.soil_humidity),
            func.max(SensorData.soil_humidity),
            func.avg(SensorData.env_temperature),
            func.min(SensorData.env_temperature),
            func.max(SensorData.env_temperature),
            func.avg(SensorData.env_humidity),
            func.min(SensorData.env_humidity),
            func.max(SensorData.env_humidity),
            func.avg(SensorData.brightness),
            func.min(SensorData.brightness),
            func.max(SensorData.brightness),
            func.avg(SensorData.co2_ppm),
            func.min(SensorData.co2_ppm),
            func.max(SensorData.co2_ppm),
        ).first()
    )

    sample_count = int(aggregates[0] or 0)
    if sample_count == 0:
        return {
            "sample_count": 0,
            "metrics": {},
            "trend": {},
            "latest_data": None,
            "first_data": None,
        }

    latest_data = base_query.order_by(SensorData.server_time.desc()).first()
    first_data = base_query.order_by(SensorData.server_time.asc()).first()

    def metric_summary(avg_value, min_value, max_value, latest_value):
        return {
            "avg": round(float(avg_value), 2) if avg_value is not None else None,
            "min": round(float(min_value), 2) if min_value is not None else None,
            "max": round(float(max_value), 2) if max_value is not None else None,
            "latest": round(float(latest_value), 2) if latest_value is not None else None,
        }

    metrics = {
        "soil_humidity": metric_summary(aggregates[1], aggregates[2], aggregates[3], latest_data.soil_humidity),
        "env_temperature": metric_summary(aggregates[4], aggregates[5], aggregates[6], latest_data.env_temperature),
        "env_humidity": metric_summary(aggregates[7], aggregates[8], aggregates[9], latest_data.env_humidity),
        "brightness": metric_summary(aggregates[10], aggregates[11], aggregates[12], latest_data.brightness),
    }

    first_co2 = base_query.filter(SensorData.co2_ppm.isnot(None)).order_by(SensorData.server_time.asc()).first()
    last_co2 = base_query.filter(SensorData.co2_ppm.isnot(None)).order_by(SensorData.server_time.desc()).first()
    metrics["co2_ppm"] = metric_summary(
        aggregates[13], aggregates[14], aggregates[15], last_co2.co2_ppm if last_co2 else None
    )

    def build_trend(start_value, latest_value, tolerance):
        delta = round(float(latest_value) - float(start_value), 2)
        if abs(delta) <= tolerance:
            label = "stable"
        elif delta > 0:
            label = "rising"
        else:
            label = "falling"
        return {"delta": delta, "label": label}

    trend = {
        "soil_humidity": build_trend(first_data.soil_humidity, latest_data.soil_humidity, 0.5),
        "env_temperature": build_trend(first_data.env_temperature, latest_data.env_temperature, 0.3),
        "env_humidity": build_trend(first_data.env_humidity, latest_data.env_humidity, 0.5),
        "brightness": build_trend(first_data.brightness, latest_data.brightness, 5),
    }
    if first_co2 and last_co2:
        trend["co2_ppm"] = build_trend(first_co2.co2_ppm, last_co2.co2_ppm, 30)

    return {
        "sample_count": sample_count,
        "metrics": metrics,
        "trend": trend,
        "latest_data": serialize_sensor_row(latest_data),
        "first_data": serialize_sensor_row(first_data),
    }
