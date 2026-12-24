#include <Wire.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>
#include <DHT.h>
#include <WiFi.h>
#include <WebServer.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>
#include <Preferences.h>

// -------------------------- WiFi配置 --------------------------
const char* ssid = "星有千千杰";       // 替换为你的WiFi SSID
const char* password = "xingqiu99";   // 替换为你的WiFi密码
WebServer server(80);                   // 原有Web服务器端口80

// -------------------------- 后端接口配置（新增：替换为你的Flask后端IP） --------------------------
const char* BACKEND_IP = "10.191.39.225";  // 后端电脑/服务器的局域网IP
const int BACKEND_PORT = 5000;             // 后端端口（默认5000）
String UPLOAD_URL = "http://" + String(BACKEND_IP) + ":" + String(BACKEND_PORT) + "/api/esp32/upload";

// -------------------------- 模块参数配置 --------------------------
// OLED屏幕设置（128x64，I2C协议）
#define SCREEN_WIDTH 128
#define SCREEN_HEIGHT 64
Adafruit_SSD1306 display(SCREEN_WIDTH, SCREEN_HEIGHT, &Wire, -1);

// DHT11温湿度传感器设置
#define DHTPIN 4         // 数据引脚接ESP32 D4
#define DHTTYPE DHT11    // 传感器类型：DHT11
DHT dht(DHTPIN, DHTTYPE);

// 传感器引脚定义
#define SOIL_MOISTURE_PIN 34  // 土壤湿度传感器AO接ESP32 ADC34
#define LIGHT_SENSOR_PIN 35   // 光照传感器AO接ESP32 ADC35

// 执行器引脚定义
#define LIGHT_PIN 5           // LED灯接ESP32 D5（串1kΩ限流电阻）
#define BUZZER_PIN 18         // 蜂鸣器接ESP32 D18（有源蜂鸣器）

// 按键引脚定义（INPUT_PULLUP模式，一端接GPIO，一端接GND）
#define TEMP_BUTTON 14        // 温度报警阈值调整按键（D14）
#define HUMIDITY_BUTTON 15    // 湿度报警阈值调整按键（D15）
#define LIGHT_BUTTON 16       // 光照LED控制阈值按键（D16）
#define SOIL_BUTTON 17        // 土壤湿度报警阈值调整按键（D17）

// -------------------------- 阈值与状态变量 --------------------------
// 报警阈值（优先使用后端同步的阈值，按键调整仅临时生效）
float tempAlarmThreshold = 30.0;    // 温度报警阈值（默认30℃）
float humiAlarmThreshold = 50.0;    // 湿度报警阈值（默认50%）
int soilAlarmThreshold = 30;        // 土壤湿度报警阈值（默认30%）
int lightLEDThreshold = 60;         // 补光阈值（默认60%）

// 传感器数据变量
float temperature = 0.0;       // 温度读数
float humidity = 0.0;          // 湿度读数
int lightLevel = 0;            // 光敏值（0-100%，数值越大越亮）
int soilMoisture = 0;          // 土壤湿度（0-100%，数值越大越湿）
bool dhtDataValid = false;     // DHT11 温湿度是否有效
bool sensorDataValid = false;  // 只有温湿度读数有效时才允许上传

// 控制模式：auto = 本地阈值控制；manual = 只接受远程指令
String controlMode = "auto";
Preferences preferences;

// 指令回执队列（RAM，重启丢失；指令 60 秒过期，窗口很短）
struct CommandAck {
  int id;
  bool ok;
  String message;
};
const int MAX_COMMAND_ACKS = 8;
CommandAck commandAcks[MAX_COMMAND_ACKS];
int commandAckCount = 0;

// 按键消抖变量
int lastTempBtnState = HIGH;
int lastHumiBtnState = HIGH;
int lastLightBtnState = HIGH;
int lastSoilBtnState = HIGH;
unsigned long lastTempDebounceTime = 0;
unsigned long lastHumiDebounceTime = 0;
unsigned long lastLightDebounceTime = 0;
unsigned long lastSoilDebounceTime = 0;
const unsigned long debounceDelay = 50;  // 消抖延时（50ms）

// 蜂鸣器控制变量
unsigned long buzzerStartMillis = 0;
const long BUZZER_DURATION = 1000;    // 蜂鸣器报警时长（1秒）
bool isBuzzerActive = false;          // 蜂鸣器工作状态标记

// 传感器数据定时更新变量
unsigned long lastSensorUpdateTime = 0;
const long SENSOR_UPDATE_INTERVAL = 2000;

// -------------------------- WiFi传输相关变量 --------------------------
unsigned long lastUploadTime = 0;          // 上次上传数据时间
const long UPLOAD_INTERVAL = 5000;         // 上传间隔（5秒）
bool isThresholdSynced = false;            // 阈值是否已从后端同步
String deviceId = "Agri_IoT_001";         // 设备唯一ID（区分多设备）
const char* DEVICE_KEY = "";               // 与后端 DEVICE_API_KEY 一致；留空表示不校验

// -------------------------- 网页HTML模板 --------------------------
String createWebPage() {
  String html = "<!DOCTYPE html>";
  html += "<html lang='zh-CN'>";
  html += "<head><meta charset='UTF-8'><meta name='viewport' content='width=device-width, initial-scale=1.0'>";
  html += "<title>环境监测系统</title>";
  html += "<style>body{font-family:Arial,sans-serif;max-width:800px;margin:0 auto;padding:20px;}";
  html += ".card{background:#f0f8ff;border-radius:10px;padding:20px;margin-bottom:20px;box-shadow:0 2px 5px #ccc;}";
  html += ".title{text-align:center;color:#2c3e50;font-size:24px;margin-bottom:30px;}";
  html += ".data-item{font-size:18px;margin:10px 0;padding:10px;border-bottom:1px solid #eee;}";
  html += ".alarm{color:#e74c3c;font-weight:bold;}";
  html += ".normal{color:#27ae60;}";
  html += ".threshold{color:#3498db;}";
  html += ".backend-sync{color:#16a085;}";  // 后端同步状态样式
  html += "</style></head>";
  
  html += "<body><h1 class='title'>🌱 环境监测系统</h1>";
  
  // 后端同步状态提示
  html += "<div class='card'>";
  html += "<div class='data-item backend-sync'>🔗 后端同步状态：";
  html += isThresholdSynced ? "✅ 已同步最新阈值" : "❌ 未同步（请检查后端）";
  html += "</div>";
  html += "</div>";
  
  // 传感器数据卡片
  html += "<div class='card'>";
  html += "<h2>实时传感器数据</h2>";
  html += "<div class='data-item'>温度：" + String(temperature) + "℃ <span class='threshold'>(报警阈值：" + String(tempAlarmThreshold) + "℃)</span> ";
  html += (temperature > tempAlarmThreshold) ? "<span class='alarm'>⚠️ 超温报警</span>" : "<span class='normal'>✅ 正常</span>";
  html += "</div>";
  
  html += "<div class='data-item'>湿度：" + String(humidity) + "% <span class='threshold'>(报警阈值：" + String(humiAlarmThreshold) + "%)</span> ";
  html += (humidity < humiAlarmThreshold) ? "<span class='alarm'>⚠️ 低湿报警</span>" : "<span class='normal'>✅ 正常</span>";
  html += "</div>";
  
  html += "<div class='data-item'>土壤湿度：" + String(soilMoisture) + "% <span class='threshold'>(报警阈值：" + String(soilAlarmThreshold) + "%)</span> ";
  html += (soilMoisture < soilAlarmThreshold) ? "<span class='alarm'>⚠️ 土壤干旱报警</span>" : "<span class='normal'>✅ 正常</span>";
  html += "</div>";
  
  html += "<div class='data-item'>光敏值：" + String(lightLevel) + "% <span class='threshold'>(补光阈值：" + String(lightLEDThreshold) + "%)</span> ";
  html += "</div>";
  html += "</div>";
  
  // 设备状态卡片
  html += "<div class='card'>";
  html += "<h2>设备状态</h2>";
  html += "<div class='data-item'>LED灯：";
  html += isGrowLightOn() ? "<span class='normal'>✅ 开启</span>" : "<span class='normal'>❌ 关闭</span>";
  html += "</div>";
  
  html += "<div class='data-item'>蜂鸣器：";
  html += isBuzzerActive ? "<span class='alarm'>⚠️ 报警中</span>" : "<span class='normal'>✅ 关闭</span>";
  html += "</div>";
  html += "</div>";
  
  // 自动刷新（5秒刷新一次页面）
  html += "<script>setTimeout(function(){location.reload();},5000);</script>";
  html += "</body></html>";
  
  return html;
}

// -------------------------- Web服务器回调函数 --------------------------
void handleRoot() {
  String html = createWebPage();
  server.send(200, "text/html", html);
}

void handleNotFound() {
  server.send(404, "text/plain", "页面未找到！");
}

int clampPercent(int value) {
  if (value < 0) return 0;
  if (value > 100) return 100;
  return value;
}

int rawToPercent(int rawValue) {
  int constrained = constrain(rawValue, 0, 4095);
  return clampPercent((constrained * 100 + 2047) / 4095);
}

int rawToSoilHumidityPercent(int rawValue) {
  return 100 - rawToPercent(rawValue);
}

int rawToBrightnessPercent(int rawValue) {
  return 100 - rawToPercent(rawValue);
}

const uint8_t LIGHT_ON_LEVEL = HIGH;
const uint8_t LIGHT_OFF_LEVEL = LOW;

void setGrowLight(bool enabled) {
  digitalWrite(LIGHT_PIN, enabled ? LIGHT_ON_LEVEL : LIGHT_OFF_LEVEL);
}

bool isGrowLightOn() {
  return digitalRead(LIGHT_PIN) == LIGHT_ON_LEVEL;
}

// -------------------------- WiFi初始化函数 --------------------------
void initWiFi() {
  Serial.print("正在连接WiFi: ");
  Serial.println(ssid);
  
  WiFi.begin(ssid, password);
  
  while (WiFi.status() != WL_CONNECTED) {
    delay(500);
    Serial.print(".");
  }
  
  Serial.println("");
  Serial.println("WiFi连接成功！");
  Serial.print("ESP32 IP地址: ");
  Serial.println(WiFi.localIP());
  Serial.println("请在浏览器中输入上述IP地址访问监测页面");
  
  // WiFi连接成功后立即同步后端阈值
  Serial.println("开始同步后端阈值配置...");
  fetchThresholdFromBackend();
}

// -------------------------- 从后端获取阈值配置 --------------------------
void fetchThresholdFromBackend() {
  if (WiFi.status() != WL_CONNECTED) {
    Serial.println("WiFi未连接，跳过阈值同步");
    return;
  }

  String thresholdUrl = String("http://") + String(BACKEND_IP) + ":" + String(BACKEND_PORT)
                        + "/api/threshold/get?device_id=" + deviceId;
  HTTPClient http;
  http.begin(thresholdUrl);
  if (DEVICE_KEY[0] != '\0') http.addHeader("X-Device-Key", DEVICE_KEY);
  Serial.print("正在请求后端阈值：");
  Serial.println(thresholdUrl);

  int httpCode = http.GET();
  if (httpCode == 200) {
    String response = http.getString();
    Serial.println("后端阈值响应：" + response);

    // 解析JSON格式的阈值数据
    StaticJsonDocument<1024> doc;
    DeserializationError error = deserializeJson(doc, response);
    
    if (!error && doc["status"] == "success") {
      JsonObject data = doc["data"];
      // 更新本地阈值（覆盖默认值）
      tempAlarmThreshold = data["env_temp_max"];
      humiAlarmThreshold = clampPercent(data["env_humidity_min"]);     // 按需调整字段对应关系
      soilAlarmThreshold = clampPercent(data["soil_humidity_min"]);
      lightLEDThreshold = clampPercent(data["brightness_min"]);

      isThresholdSynced = true;
      Serial.println("✅ 阈值同步成功！");
      Serial.printf("同步后阈值：温度=%.1f℃, 湿度=%.1f%%, 土壤=%d, 光照=%d\n",
                    tempAlarmThreshold, humiAlarmThreshold, soilAlarmThreshold, lightLEDThreshold);
      
      // OLED显示同步成功提示
      display.clearDisplay();
      display.setCursor(0, 10);
      display.print("✅ 阈值同步成功");
      display.setCursor(0, 25);
      display.print("Temp: "); display.print(tempAlarmThreshold); display.print("C");
      display.setCursor(0, 40);
      display.print("Soil: "); display.print(soilAlarmThreshold);
      display.display();
      delay(2000);
    } else {
      Serial.println("❌ 阈值解析失败：" + String(error.c_str()));
      isThresholdSynced = false;
    }
  } else {
    Serial.printf("❌ 阈值请求失败，错误码：%d\n", httpCode);
    isThresholdSynced = false;
  }

  http.end();  // 释放连接
}

void uploadDataToBackend() {
  if (WiFi.status() != WL_CONNECTED) {
    Serial.println("WiFi未连接，跳过数据上传");
    return;
  }

  if (!sensorDataValid) {
    Serial.println("传感器数据无效，跳过数据上传");
    return;
  }

  HTTPClient http;
  http.begin(UPLOAD_URL);
  http.setTimeout(3000);
  http.addHeader("Content-Type", "application/json");  // 指定JSON格式
  if (DEVICE_KEY[0] != '\0') http.addHeader("X-Device-Key", DEVICE_KEY);

  // 构建JSON数据
  StaticJsonDocument<1024> doc;
  doc["device_id"] = deviceId;
  doc["soil_humidity"] = soilMoisture;          // 土壤湿度
  doc["env_temperature"] = temperature;        // 环境温度
  doc["env_humidity"] = humidity;              // 环境湿度
  doc["brightness"] = lightLevel;              // 光敏值
  doc["timestamp"] = millis();                 // ESP32本地时间戳
  doc["light_state"] = isGrowLightOn() ? "on" : "off";
  doc["control_mode"] = controlMode;
  JsonArray acks = doc.createNestedArray("command_acks");
  for (int i = 0; i < commandAckCount; i++) {
    JsonObject ack = acks.createNestedObject();
    ack["id"] = commandAcks[i].id;
    ack["status"] = commandAcks[i].ok ? "executed" : "failed";
    if (!commandAcks[i].ok) {
      ack["message"] = commandAcks[i].message;
    }
  }

  String requestBody;
  serializeJson(doc, requestBody);
  Serial.print("上传数据：");
  Serial.println(requestBody);

  // 发送POST请求
  int httpCode = http.POST(requestBody);
  if (httpCode == 200) {
    String response = http.getString();
    Serial.println("✅ 数据上传成功，后端响应：" + response);

    // 解析后端返回的最新阈值（上传数据时同步）
    StaticJsonDocument<1024> resDoc;
    DeserializationError error = deserializeJson(resDoc, response);
    if (!error && resDoc["status"] == "success") {
      JsonObject threshold = resDoc["current_threshold"];
      if (!threshold.isNull()) {
        // 更新本地阈值
        tempAlarmThreshold = threshold["env_temp_max"];
        humiAlarmThreshold = clampPercent(threshold["env_humidity_min"]);
        soilAlarmThreshold = clampPercent(threshold["soil_humidity_min"]);
        lightLEDThreshold = clampPercent(threshold["brightness_min"]);

        isThresholdSynced = true;
        Serial.println("🔄 上传数据时同步阈值成功");
      }
      commandAckCount = 0;
    }
  } else {
    Serial.printf("❌ 数据上传失败，错误码：%d，原因：%s\n", 
                  httpCode, http.errorToString(httpCode).c_str());
  }

  http.end();  // 释放连接
}

void fetchCommandsFromBackend() {
  if (WiFi.status() != WL_CONNECTED) {
    return;
  }

  String url = "http://" + String(BACKEND_IP) + ":" + String(BACKEND_PORT)
               + "/api/esp32/commands?device_id=" + deviceId;

  HTTPClient http;
  http.setTimeout(3000);
  http.begin(url);
  if (DEVICE_KEY[0] != '\0') http.addHeader("X-Device-Key", DEVICE_KEY);

  int httpCode = http.GET();
  if (httpCode != 200) {
    Serial.printf("❌ 指令轮询失败，错误码：%d\n", httpCode);
    http.end();
    return;
  }

  String response = http.getString();
  StaticJsonDocument<1024> doc;
  DeserializationError error = deserializeJson(doc, response);
  if (error || doc["status"] != "success") {
    Serial.println("❌ 指令解析失败：" + response);
    http.end();
    return;
  }

  JsonArray commands = doc["data"]["commands"].as<JsonArray>();
  for (JsonObject command : commands) {
    int id = command["id"];
    String name = command["command"].as<String>();
    bool ok = true;
    String message = "";

    if (name == "set_light") {
      String state = command["params"]["state"].as<String>();
      if (controlMode == "manual") {
        setGrowLight(state == "on");
        Serial.printf("💡 执行指令 #%d：补光灯 %s\n", id, state.c_str());
      } else {
        ok = false;
        message = "auto mode";
      }
    } else if (name == "set_mode") {
      String mode = command["params"]["mode"].as<String>();
      controlMode = (mode == "manual") ? "manual" : "auto";
      preferences.putString("mode", controlMode);
      Serial.printf("🎛 执行指令 #%d：控制模式 %s\n", id, controlMode.c_str());
    } else {
      ok = false;
      message = "unknown command";
    }

    if (commandAckCount < MAX_COMMAND_ACKS) {
      commandAcks[commandAckCount].id = id;
      commandAcks[commandAckCount].ok = ok;
      commandAcks[commandAckCount].message = message;
      commandAckCount++;
    }
  }

  http.end();
}

void setup() {
  Serial.begin(115200);

  // OLED初始化
  if (!display.begin(SSD1306_SWITCHCAPVCC, 0x3C)) {
    Serial.println(F("SSD1306 allocation failed"));
    for (;;);
  }
  display.clearDisplay();
  display.setTextSize(1);
  display.setTextColor(SSD1306_WHITE);

  // DHT11传感器初始化
  dht.begin();
  delay(2000);
  soilAlarmThreshold = 30;
  lightLEDThreshold = 60;

  // 引脚模式配置
  pinMode(LIGHT_PIN, OUTPUT);
  pinMode(BUZZER_PIN, OUTPUT);
  pinMode(TEMP_BUTTON, INPUT_PULLUP);
  pinMode(HUMIDITY_BUTTON, INPUT_PULLUP);
  pinMode(LIGHT_BUTTON, INPUT_PULLUP);
  pinMode(SOIL_BUTTON, INPUT_PULLUP);

  // 执行器初始状态
  setGrowLight(false);
  digitalWrite(BUZZER_PIN, HIGH);

  // 从 NVS 恢复控制模式
  preferences.begin("agri", false);
  controlMode = preferences.getString("mode", "auto");
  if (controlMode != "manual") {
    controlMode = "auto";
  }

  // WiFi初始化
  initWiFi();

  // Web服务器路由配置
  server.on("/", handleRoot);
  server.onNotFound(handleNotFound);
  server.begin();
  Serial.println("Web服务器已启动");

  // OLED开机提示
  display.setCursor(0, 10);
  display.print("WiFi已连接，IP:");
  display.setCursor(0, 25);
  display.print(WiFi.localIP().toString());
  display.setCursor(0, 40);
  display.print("浏览器输入IP访问网页");
  display.display();
  delay(3000);
}

// -------------------------- 主循环 --------------------------
void loop() {
  unsigned long currentTime = millis();

  // 每2秒更新一次传感器数据
  if (currentTime - lastSensorUpdateTime >= SENSOR_UPDATE_INTERVAL) {
    readSensors();
    lastSensorUpdateTime = currentTime;
  }

  // 每5秒上传一次数据到后端
  if (currentTime - lastUploadTime >= UPLOAD_INTERVAL) {
    uploadDataToBackend();
    fetchCommandsFromBackend();
    lastUploadTime = currentTime;
  }

  // 原有逻辑：按键检测、控制逻辑、OLED显示、Web服务器处理
  checkButtons();
  controlLogic();
  displayData();
  server.handleClient();

  delay(50);
}

// -------------------------- 传感器数据读取函数 --------------------------
void readSensors() {
  soilMoisture = rawToSoilHumidityPercent(analogRead(SOIL_MOISTURE_PIN));
  lightLevel = rawToBrightnessPercent(analogRead(LIGHT_SENSOR_PIN));
  humidity = dht.readHumidity();
  temperature = dht.readTemperature();

  if (isnan(humidity) || isnan(temperature)) {
    Serial.println("DHT11传感器读取失败！");
    dhtDataValid = false;
    sensorDataValid = false;
    Serial.print("土壤湿度: "); Serial.print(soilMoisture); Serial.print("%, ");
    Serial.print("光敏值: "); Serial.print(lightLevel); Serial.println("%");
    return;
  }

  dhtDataValid = true;
  sensorDataValid = true;

  Serial.print("温度: "); Serial.print(temperature); Serial.print("℃, ");
  Serial.print("湿度: "); Serial.print(humidity); Serial.print("%, ");
  Serial.print("土壤湿度: "); Serial.print(soilMoisture); Serial.print("%, ");
  Serial.print("光敏值: "); Serial.print(lightLevel); Serial.println("%");
}

// -------------------------- 按键检测与阈值调整函数 --------------------------
void checkButtons() {
  unsigned long currentTime = millis();

  // 1. 温度报警阈值按键
  int tempBtnState = digitalRead(TEMP_BUTTON);
  if (currentTime - lastTempDebounceTime > debounceDelay) {
    if (tempBtnState != lastTempBtnState) {
      lastTempDebounceTime = currentTime;
      if (tempBtnState == LOW) {
        tempAlarmThreshold += 1.0;
        if (tempAlarmThreshold > 40.0) tempAlarmThreshold = 20.0;
        Serial.print("温度报警阈值已调整为: "); Serial.println(tempAlarmThreshold);
        Serial.println("当前报警条件：温度 > " + String(tempAlarmThreshold) + "℃");
      }
      lastTempBtnState = tempBtnState;
    }
  }

  // 2. 湿度报警阈值按键
  int humiBtnState = digitalRead(HUMIDITY_BUTTON);
  if (currentTime - lastHumiDebounceTime > debounceDelay) {
    if (humiBtnState != lastHumiBtnState) {
      lastHumiDebounceTime = currentTime;
      if (humiBtnState == LOW) {
        humiAlarmThreshold += 5.0;
        if (humiAlarmThreshold > 90.0) humiAlarmThreshold = 30.0;
        Serial.print("湿度报警阈值已调整为: "); Serial.println(humiAlarmThreshold);
        Serial.println("当前报警条件：湿度 < " + String(humiAlarmThreshold) + "%");
      }
      lastHumiBtnState = humiBtnState;
    }
  }

  // 3. 光照LED控制阈值按键
  int lightBtnState = digitalRead(LIGHT_BUTTON);
  if (currentTime - lastLightDebounceTime > debounceDelay) {
    if (lightBtnState != lastLightBtnState) {
      lastLightDebounceTime = currentTime;
      if (lightBtnState == LOW) {
        lightLEDThreshold += 5;
        if (lightLEDThreshold > 100) lightLEDThreshold = 10;
        Serial.print("光照LED控制阈值已调整为: "); Serial.println(lightLEDThreshold);
        Serial.println("当前LED控制条件：光敏值 <= " + String(lightLEDThreshold) + " 时补光开启");
      }
      lastLightBtnState = lightBtnState;
    }
  }

  // 4. 土壤湿度报警阈值按键
  int soilBtnState = digitalRead(SOIL_BUTTON);
  if (currentTime - lastSoilDebounceTime > debounceDelay) {
    if (soilBtnState != lastSoilBtnState) {
      lastSoilDebounceTime = currentTime;
      if (soilBtnState == LOW) {
        soilAlarmThreshold += 5;
        if (soilAlarmThreshold > 90) soilAlarmThreshold = 10;
        Serial.print("土壤湿度报警阈值已调整为: "); Serial.println(soilAlarmThreshold);
        Serial.println("当前报警条件：土壤湿度 < " + String(soilAlarmThreshold) + "%");
      }
      lastSoilBtnState = soilBtnState;
    }
  }
}

// -------------------------- 核心控制逻辑函数 --------------------------
void controlLogic() {
  bool alarmTriggered = false;

  // 1. LED控制逻辑：仅自动模式生效
  if (controlMode == "auto") {
    if (lightLevel <= lightLEDThreshold) {
      setGrowLight(true);
      static bool lastLedState = LOW;
      if (lastLedState != HIGH) {
        Serial.println("LED开启：光敏值低于补光阈值，需要补光");
        lastLedState = HIGH;
      }
    } else {
      setGrowLight(false);
      static bool lastLedState = HIGH;
      if (lastLedState != LOW) {
        Serial.println("LED关闭：光敏值高于补光阈值，无需补光");
        lastLedState = LOW;
      }
    }
  }

  // 2. 报警条件判断
  if (dhtDataValid && temperature > tempAlarmThreshold) {
    alarmTriggered = true;
    static bool lastTempAlarm = false;
    if (!lastTempAlarm) {
      Serial.print("⚠️ 警告！室内温度过高 - 当前");
      Serial.print(temperature); Serial.print("℃ > 报警阈值"); Serial.print(tempAlarmThreshold); Serial.println("℃");
      lastTempAlarm = true;
    }
  } else {
    static bool lastTempAlarm = true;
    lastTempAlarm = false;
  }

  if (dhtDataValid && humidity < humiAlarmThreshold) {
    alarmTriggered = true;
    static bool lastHumiAlarm = false;
    if (!lastHumiAlarm) {
      Serial.print("⚠️ 警告！室内干燥度过高 - 当前");
      Serial.print(humidity); Serial.print("% < 报警阈值"); Serial.print(humiAlarmThreshold); Serial.println("%");
      lastHumiAlarm = true;
    }
  } else {
    static bool lastHumiAlarm = true;
    lastHumiAlarm = false;
  }

  if (soilMoisture < soilAlarmThreshold) {
    alarmTriggered = true;
    static bool lastSoilAlarm = false;
    if (!lastSoilAlarm) {
      Serial.print("⚠️ 警告！土壤湿度过低 - 当前");
      Serial.print(soilMoisture); Serial.print("% < 报警阈值"); Serial.print(soilAlarmThreshold); Serial.println("%");
      lastSoilAlarm = true;
    }
  } else {
    static bool lastSoilAlarm = true;
    lastSoilAlarm = false;
  }

  // 3. 蜂鸣器控制
  unsigned long currentMillis = millis();
  if (alarmTriggered && !isBuzzerActive) {
    digitalWrite(BUZZER_PIN, LOW);
    buzzerStartMillis = currentMillis;
    isBuzzerActive = true;
    Serial.println("🔔 蜂鸣器启动：1秒长音报警");
  } else if (isBuzzerActive) {
    if (currentMillis - buzzerStartMillis >= BUZZER_DURATION) {
      digitalWrite(BUZZER_PIN, HIGH);
      isBuzzerActive = false;
      Serial.println("🔕 蜂鸣器关闭：1秒报警结束");
    }
  }
}

// -------------------------- OLED显示函数 --------------------------
void displayData() {
  display.clearDisplay();

  display.setCursor(0, 0);
  display.print("Temp: "); display.print(temperature); display.print("C >");
  display.print(tempAlarmThreshold); display.print("报警");

  display.setCursor(0, 12);
  if (dhtDataValid) {
    display.print("Humi: "); display.print(humidity); display.print("% <");
    display.print(humiAlarmThreshold); display.print("报警");
  } else {
    display.print("Humi: DHT FAIL");
  }

  display.setCursor(0, 24);
  display.print("Soil: "); display.print(soilMoisture); display.print("% <");
  display.print(soilAlarmThreshold); display.print("报警");

  display.setCursor(0, 36);
  display.print("Light: "); display.print(lightLevel); display.print("% <=");
  display.print(lightLEDThreshold); display.print("%补光");

  display.setCursor(0, 48);
  display.print("LED: "); display.print(isGrowLightOn() ? "ON" : "OFF");
  display.setCursor(45, 48);
  display.print("Buzzer: "); display.print(isBuzzerActive ? "ON" : "OFF");

  display.display();
}
