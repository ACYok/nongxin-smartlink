from extensions import db


class Threshold(db.Model):
    __tablename__ = "thresholds"

    id = db.Column(db.Integer, primary_key=True, autoincrement=True)
    soil_humidity_min = db.Column(db.Numeric(5, 1), default=30.0)
    soil_humidity_max = db.Column(db.Numeric(5, 1), default=70.0)
    env_temp_min = db.Column(db.Numeric(5, 1), default=10.0)
    env_temp_max = db.Column(db.Numeric(5, 1), default=35.0)
    env_humidity_min = db.Column(db.Numeric(5, 1), default=40.0)
    env_humidity_max = db.Column(db.Numeric(5, 1), default=85.0)
    brightness_min = db.Column(db.Integer, default=60)
    updated_time = db.Column(db.DateTime, nullable=False)
