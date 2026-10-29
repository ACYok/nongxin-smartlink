from flask import Flask
from flask_cors import CORS

from blueprints import register_blueprints
from config import Config, DEBUG, FLASK_PORT
from extensions import db
from models import AlertEvent, Device, DeviceCommand, SensorData, Threshold, User  # noqa: F401  确保建表前模型已注册


def create_app():
    app = Flask(__name__)
    CORS(app)
    app.config.from_object(Config)

    db.init_app(app)
    register_blueprints(app)

    with app.app_context():
        db.create_all()

    return app


app = create_app()


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=FLASK_PORT, debug=DEBUG)
