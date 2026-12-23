from flask import Flask
from flask_cors import CORS

from blueprints import register_blueprints
from config import Config, CORS_ORIGINS, DEBUG, FLASK_PORT
from extensions import db
from models import AlertEvent, Device, DeviceCommand, SensorData, Threshold, User  # noqa: F401  确保建表前模型已注册
from utils.security import register_auth_guard


def create_app():
    app = Flask(__name__)
    origins = "*" if "*" in CORS_ORIGINS else CORS_ORIGINS
    CORS(
        app,
        resources={r"/api/*": {"origins": origins}},
        allow_headers=["Content-Type", "X-Auth-Token", "X-Admin-Token", "X-Device-Key"],
    )
    app.config.from_object(Config)

    db.init_app(app)
    register_blueprints(app)
    register_auth_guard(app)

    with app.app_context():
        db.create_all()

    return app


app = create_app()


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=FLASK_PORT, debug=DEBUG)
