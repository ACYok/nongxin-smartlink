from extensions import db


class SensorData(db.Model):
    __tablename__ = "sensor_data"

    id = db.Column(db.Integer, primary_key=True, autoincrement=True)
    device_id = db.Column(db.String(50), nullable=False)
    soil_humidity = db.Column(db.Numeric(5, 1), nullable=False)
    env_temperature = db.Column(db.Numeric(5, 1), nullable=False)
    env_humidity = db.Column(db.Numeric(5, 1), nullable=False)
    brightness = db.Column(db.Integer, nullable=False)
    timestamp = db.Column(db.BigInteger, nullable=False)
    server_time = db.Column(db.DateTime, nullable=False)
    co2_ppm = db.Column(db.Integer, nullable=True)
