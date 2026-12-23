#include <Arduino.h>
#include <DHT.h>
#include <WiFi.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>

// ============================================================
//  智能环境控制系统  v3.0
//  ESP32 + 补光 + CO₂排风 + 温湿度 + 自动浇灌
// ============================================================
//
//  【完整接线图】
//
//   💡 LED:  VCC→5V   GND→GND  IN→GPIO5
//   🔆 LDR:  VCC→3.3V GND→GND  AO→GPIO34
//   🌡️ DHT11:VCC→3.3V GND→GND  DAT→GPIO19
//   📊 JW01: VCC→3.3V GND→GND  A→GPIO17  B→GPIO16
//   🌬️ FAN:  VCC→电源 GND→GND  IN→GPIO18
//   💧 水泵: HS-F04A模块(L9110S)
//             VCC→泵电源  GND→GND(共地!)
//             INA→GPIO25  INB→GPIO26
//             Motor端子→水泵
//   🌱 土壤: VCC→3.3V GND→GND  AO→GPIO33
//   🎤 语音: YB-MAB01-V11 语音模块
//             5V→ESP32 5V  GND→GND
//             TX1→GPIO13  RX1→GPIO14  (交叉!)
//
// ============================================================

// ===================== 网络配置 =====================
const char* WIFI_SSID       = "替换为WiFi名称";
const char* WIFI_PASSWORD   = "替换为WiFi密码";
const char* BACKEND_HOST    = "10.191.39.225";
const int   BACKEND_PORT    = 5000;
const char* DEVICE_ID       = "Agri_IoT_002";
const char* DEVICE_KEY      = "";              // 与后端 DEVICE_API_KEY 一致；留空表示不校验
#define NET_INTERVAL_MS   5000
#define HTTP_TIMEOUT_MS   2000
#define WIFI_RETRY_MS     10000

// ===================== 引脚定义 =====================
#define LED_PIN         5
#define LDR_PIN         34
#define FAN_PIN         21
#define DHT_PIN         19
#define JW01_RX_PIN     16
#define JW01_TX_PIN     17
#define PUMP_INA        25      // 水泵 L9110S INA (PWM调速)
#define PUMP_INB        26      // 水泵 L9110S INB (LOW=正转)
#define SOIL_PIN        33      // 土壤湿度 ADC
#define VOICE_RX_PIN    13      // 语音模块 TX1 → ESP32 RX (UART1)
#define VOICE_TX_PIN    14      // 语音模块 RX1 → ESP32 TX (UART1)

// ===================== 语音模块参数 =====================
#define VOICE_BAUD      115200
#define VOICE_FRAME_LEN 5
#define VOICE_HEADER0   0xAA
#define VOICE_HEADER1   0x55
#define VOICE_FOOTER    0xFB

// 语音指令 → 动作映射 (可通过 VOICE MAP <ID> <动作> 动态修改)
// 动作: AUTO / LED_ON / LED_OFF / FAN_ON / FAN_OFF / PUMP_ON / PUMP_OFF / STATUS
// 默认映射基于模块出厂"小车控制"固件
enum VoiceAction {
  VA_NONE = 0,
  VA_AUTO, VA_LED_ON, VA_LED_OFF,
  VA_FAN_ON, VA_FAN_OFF,
  VA_PUMP_ON, VA_PUMP_OFF,
  VA_STATUS
};
#define VOICE_MAP_SIZE 256
VoiceAction voiceMap[VOICE_MAP_SIZE] = {VA_NONE};

void initVoiceMap() {
  voiceMap[0x5D] = VA_LED_ON;     // 开灯
  voiceMap[0x5F] = VA_LED_OFF;    // 关灯
  voiceMap[0x60] = VA_FAN_ON;     // 打开风扇
  voiceMap[0x61] = VA_FAN_OFF;    // 关闭风扇
  voiceMap[0x62] = VA_PUMP_ON;    // 打开水泵
  voiceMap[0x63] = VA_PUMP_OFF;   // 关闭水泵
  voiceMap[0x64] = VA_AUTO;       // 自动模式
  voiceMap[0x65] = VA_STATUS;     // 查看状况
}

// ===================== PWM 通道 =====================
// ESP32 Arduino core 3.x：ledcAttach 自动分配通道号，这里用变量保存
int LEDC_CH_LED, LEDC_CH_FAN, LEDC_CH_PUMP;
#define LEDC_FREQ_LED   5000
#define LEDC_FREQ_FAN   25000
#define LEDC_FREQ_PUMP  5000    // 水泵PWM频率
#define LEDC_RESOLUTION 12
#define PWM_MAX         4095

// ===================== ADC =====================
#define ADC_MAX         4095
#define LDR_SAMPLES     10
#define SOIL_SAMPLES    10

// ===================== 默认阈值（百分比语义：越大越亮 / 越湿）=====================
int brightnessMinPercent = 15;
int brightnessMaxPercent = 80;
int co2LowThreshold      = 600;
int co2HighThreshold     = 1500;
float tempLowThreshold   = 28.0f;
float tempHighThreshold  = 35.0f;
int soilMinPercent       = 30;
int soilMaxPercent       = 70;
// 中间范围保持当前状态(滞回)，避免频繁启停

// 浇灌安全限制（秒）
int pumpMaxRunSeconds   = 30;
int pumpCooldownSeconds = 600;

// 自动上报
#define REPORT_INTERVAL   30000   // 默认每30秒自动汇报一次

// ===================== 定时参数 =====================
#define SMOOTH_FACTOR   0.1f
#define AUTO_INTERVAL   50
#define FADE_STEP       8
#define FADE_DELAY      10
#define BLINK_INTERVAL  300
#define DHT_INTERVAL    2000
#define SOIL_INTERVAL   1000    // 土壤湿度检测间隔

// ===================== JW01 =====================
#define JW01_BAUD       9600
#define JW01_PACKET_LEN 6
#define JW01_HEADER0    0x2C
#define JW01_HEADER1    0x02
#define JW01_TIMEOUT    5000
#define JW01_WARMUP_MS  120000

// ===================== DHT11 =====================
DHT dht(DHT_PIN, DHT11);

// ===================== 工作模式 =====================
enum LEDMode   { LED_AUTO, LED_MANUAL, LED_BREATHE, LED_BLINK, LED_OFF };
enum FANMode   { FAN_AUTO, FAN_MANUAL, FAN_OFF };
enum PUMPMode  { PUMP_AUTO, PUMP_MANUAL, PUMP_OFF };

// ===================== 全局状态 =====================
// LED
LEDMode   ledMode       = LED_AUTO;
int       ledBrightness = 0;
int       ledTarget     = 0;
// FAN
FANMode   fanMode       = FAN_AUTO;
int       fanSpeed      = 0;
int       fanTarget     = 0;
// PUMP
PUMPMode  pumpMode      = PUMP_AUTO;
int       pumpSpeed     = 0;
int       pumpTarget    = 0;
bool      pumpRunning   = false;
unsigned long pumpStartTime = 0;
unsigned long lastWaterTime  = 0;    // 上次浇水结束时间
// LDR
float     smoothLdr     = 0;
// JW01
int       co2ppm        = 0;
int       tvocPpb       = 0;
int       ch2oPpb       = 0;
bool      jw01Online    = false;
bool      jw01WarmedUp  = false;
unsigned long jw01StartTime = 0;
unsigned long lastJw01Time  = 0;
unsigned long jw01BytesRcvd = 0;
unsigned long jw01BadFrames = 0;
// DHT11
float     temperature   = 0;
float     humidity      = 0;
bool      dhtOnline     = false;
unsigned long lastDhtTime = 0;
// Soil
float     smoothSoil    = 0;
unsigned long lastSoilTime = 0;

// 自动上报
bool      autoReport    = true;        // 默认开启自动上报
int       reportInterval = REPORT_INTERVAL / 1000;  // 上报间隔(秒)
unsigned long lastReportTime = 0;

// 事件通知去重
int       lastReportedCO2  = 0;
int       lastReportedLDR  = 0;
int       lastReportedSoil = 0;
bool      lastPumpRunning  = false;

// 语音
unsigned long lastVoiceCmdTime = 0;
int       lastVoiceCmd   = -1;

// 动画
int       fadeDir       = 1;
unsigned long lastBlinkTime = 0;
bool      blinkState    = false;
unsigned long lastAutoTime  = 0;

// ===================== 网络状态 =====================
struct CommandAck { int id; bool ok; String message; };
const int MAX_COMMAND_ACKS = 8;
CommandAck commandAcks[MAX_COMMAND_ACKS];
int commandAckCount = 0;

bool wifiReady = false;
unsigned long lastNetTime = 0;
unsigned long lastWifiRetry = 0;

// ===================== 单位换算与模式命名 =====================
int rawToPercentInverted(int raw) {
  long clamped = constrain(raw, 0, ADC_MAX);
  return constrain((int)(100 - clamped * 100L / ADC_MAX), 0, 100);
}
int ldrPercent()  { return rawToPercentInverted((int)smoothLdr); }
int soilPercent() { return rawToPercentInverted((int)smoothSoil); }

const char* ledModeName() {
  switch (ledMode) {
    case LED_AUTO: return "auto";
    case LED_MANUAL: return "manual";
    case LED_OFF: return "off";
    case LED_BREATHE: return "breathe";
    default: return "blink";
  }
}
const char* actuatorModeName(int mode, int autoMode, int manualMode) {
  if (mode == autoMode) return "auto";
  if (mode == manualMode) return "manual";
  return "off";
}

// ===================== 函数声明 =====================
void setLED(int d);          void setFan(int d);        void setPump(int d);
int  readLDR();              int  readSoil();
bool readJW01();             void readDHT();
void handleLEDAuto();        void handleFANAuto();      void handlePUMPAuto();
void handleLEDBreathe();     void handleLEDBlink();
void handleSerial();         void printStatus();        void printHelp();
void autoReportTick();       bool readVoice();          void dispatchVoice(int cmd);
void ensureWiFi();           void uploadReading();      void pollCommands();
void handleNetTick();        void applyThresholdJson(JsonObjectConst t);
void enforcePumpSafety();

void ensureWiFi() {
  if (WiFi.status() == WL_CONNECTED) { wifiReady = true; return; }
  wifiReady = false;
  if (millis() - lastWifiRetry < WIFI_RETRY_MS) return;
  lastWifiRetry = millis();
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
}

void applyThresholdJson(JsonObjectConst t) {
  if (t.containsKey("brightness_min")) brightnessMinPercent = t["brightness_min"].as<int>();
  if (t.containsKey("brightness_max")) brightnessMaxPercent = t["brightness_max"].as<int>();
  if (t.containsKey("co2_min")) co2LowThreshold = t["co2_min"].as<int>();
  if (t.containsKey("co2_max")) co2HighThreshold = t["co2_max"].as<int>();
  if (t.containsKey("env_temp_min")) tempLowThreshold = t["env_temp_min"].as<float>();
  if (t.containsKey("env_temp_max")) tempHighThreshold = t["env_temp_max"].as<float>();
  if (t.containsKey("soil_humidity_min")) soilMinPercent = (int)t["soil_humidity_min"].as<float>();
  if (t.containsKey("soil_humidity_max")) soilMaxPercent = (int)t["soil_humidity_max"].as<float>();
  if (t.containsKey("pump_max_run_seconds")) pumpMaxRunSeconds = t["pump_max_run_seconds"].as<int>();
  if (t.containsKey("pump_cooldown_seconds")) pumpCooldownSeconds = t["pump_cooldown_seconds"].as<int>();
}

void uploadReading() {
  if (!dhtOnline) { Serial.println("DHT11 无效，跳过上传"); return; }

  StaticJsonDocument<1024> doc;
  doc["device_id"] = DEVICE_ID;
  doc["soil_humidity"] = soilPercent();
  doc["env_temperature"] = temperature;
  doc["env_humidity"] = humidity;
  doc["brightness"] = ldrPercent();
  doc["timestamp"] = millis();
  bool co2Valid = jw01WarmedUp && jw01Online && (millis() - lastJw01Time <= JW01_TIMEOUT);
  if (co2Valid) doc["co2_ppm"] = co2ppm;
  else doc["co2_ppm"] = nullptr;

  doc["led_mode"] = ledModeName();
  doc["led_brightness"] = ledBrightness * 100 / PWM_MAX;
  doc["fan_mode"] = actuatorModeName(fanMode, FAN_AUTO, FAN_MANUAL);
  doc["fan_speed"] = fanSpeed * 100 / PWM_MAX;
  doc["pump_mode"] = actuatorModeName(pumpMode, PUMP_AUTO, PUMP_MANUAL);
  doc["pump_speed"] = pumpSpeed * 100 / PWM_MAX;

  JsonArray acks = doc.createNestedArray("command_acks");
  for (int i = 0; i < commandAckCount; i++) {
    JsonObject ack = acks.createNestedObject();
    ack["id"] = commandAcks[i].id;
    ack["status"] = commandAcks[i].ok ? "executed" : "failed";
    if (commandAcks[i].message.length() > 0) ack["message"] = commandAcks[i].message;
  }

  String url = String("http://") + BACKEND_HOST + ":" + BACKEND_PORT + "/api/esp32/upload";
  HTTPClient http;
  http.setTimeout(HTTP_TIMEOUT_MS);
  http.begin(url);
  http.addHeader("Content-Type", "application/json");
  if (DEVICE_KEY[0] != '\0') http.addHeader("X-Device-Key", DEVICE_KEY);

  String payload;
  serializeJson(doc, payload);
  int code = http.POST(payload);
  if (code == 200) {
    StaticJsonDocument<1024> resDoc;
    DeserializationError err = deserializeJson(resDoc, http.getString());
    if (!err) {
      JsonObjectConst current = resDoc["current_threshold"];
      if (!current.isNull()) applyThresholdJson(current);
    }
    commandAckCount = 0;
    Serial.println("上传完成");
  } else {
    Serial.printf("上传失败: HTTP %d\n", code);
  }
  http.end();
}

void queueAck(int id, bool ok, const char* message) {
  if (commandAckCount >= MAX_COMMAND_ACKS) return;
  commandAcks[commandAckCount++] = {id, ok, String(message)};
}

void startPumpManual(int target = PWM_MAX) {
  pumpMode = PUMP_MANUAL;
  pumpTarget = target;
  pumpRunning = true;
  pumpStartTime = millis();
}

void stopPump() {
  pumpRunning = false;
  pumpTarget = 0;
  pumpSpeed = 0;
  setPump(0);
}

void pollCommands() {
  String url = String("http://") + BACKEND_HOST + ":" + BACKEND_PORT + "/api/esp32/commands?device_id=" + DEVICE_ID;
  HTTPClient http;
  http.setTimeout(HTTP_TIMEOUT_MS);
  http.begin(url);
  if (DEVICE_KEY[0] != '\0') http.addHeader("X-Device-Key", DEVICE_KEY);
  int code = http.GET();
  if (code != 200) { http.end(); return; }

  StaticJsonDocument<2048> doc;
  DeserializationError err = deserializeJson(doc, http.getString());
  http.end();
  if (err) return;

  JsonArray commands = doc["data"]["commands"];
  for (JsonObject cmd : commands) {
    int id = cmd["id"] | 0;
    const char* name = cmd["command"] | "";
    JsonObjectConst params = cmd["params"];
    const char* mode = params["mode"] | "";

    if (strcmp(name, "set_led") == 0) {
      if (strcmp(mode, "auto") == 0) {
        ledMode = LED_AUTO;
      } else if (strcmp(mode, "manual") == 0) {
        ledMode = LED_MANUAL;
        ledTarget = map((int)params["brightness"], 0, 100, 0, PWM_MAX);
      } else if (strcmp(mode, "off") == 0) {
        ledMode = LED_OFF;
        ledBrightness = 0;
        setLED(0);
      } else {
        queueAck(id, false, "invalid mode");
        continue;
      }
      queueAck(id, true, "");
    } else if (strcmp(name, "set_fan") == 0) {
      if (strcmp(mode, "auto") == 0) {
        fanMode = FAN_AUTO;
      } else if (strcmp(mode, "manual") == 0) {
        fanMode = FAN_MANUAL;
        fanTarget = map((int)params["speed"], 0, 100, 0, PWM_MAX);
      } else if (strcmp(mode, "off") == 0) {
        fanMode = FAN_OFF;
        fanSpeed = 0;
        setFan(0);
      } else {
        queueAck(id, false, "invalid mode");
        continue;
      }
      queueAck(id, true, "");
    } else if (strcmp(name, "set_pump") == 0) {
      if (strcmp(mode, "auto") == 0) {
        pumpMode = PUMP_AUTO;
      } else if (strcmp(mode, "manual") == 0) {
        startPumpManual(map((int)params["speed"], 0, 100, 0, PWM_MAX));
      } else if (strcmp(mode, "off") == 0) {
        pumpMode = PUMP_OFF;
        stopPump();
        lastWaterTime = millis();
      } else {
        queueAck(id, false, "invalid mode");
        continue;
      }
      queueAck(id, true, "");
    } else {
      queueAck(id, false, "unknown command");
    }
  }
}

void handleNetTick() {
  ensureWiFi();
  if (!wifiReady) return;
  if (millis() - lastNetTime < NET_INTERVAL_MS) return;
  lastNetTime = millis();
  uploadReading();
  pollCommands();
}

void enforcePumpSafety() {
  if (!pumpRunning) return;
  if (millis() - pumpStartTime < (unsigned long)pumpMaxRunSeconds * 1000UL) return;
  stopPump();
  lastWaterTime = millis();
  if (pumpMode == PUMP_MANUAL) pumpMode = PUMP_OFF;
  Serial.println("⚠️ 水泵: 安全超时，强制停止！");
}

// ============================================================
void setup() {
  Serial.begin(115200);
  delay(500);
  printHelp();

  // LED PWM
  LEDC_CH_LED = ledcAttach(LED_PIN, LEDC_FREQ_LED, LEDC_RESOLUTION);
  setLED(0);

  // 风扇 PWM
  LEDC_CH_FAN = ledcAttach(FAN_PIN, LEDC_FREQ_FAN, LEDC_RESOLUTION);
  setFan(0);

  // 水泵 PWM (INA)
  LEDC_CH_PUMP = ledcAttach(PUMP_INA, LEDC_FREQ_PUMP, LEDC_RESOLUTION);
  pinMode(PUMP_INB, OUTPUT);
  digitalWrite(PUMP_INB, LOW);    // 固定正转方向
  setPump(0);

  // ADC (LDR + Soil)
  analogReadResolution(12);
  analogSetAttenuation(ADC_11db);
  smoothLdr   = readLDR();
  smoothSoil  = readSoil();

  // JW01
  Serial2.begin(JW01_BAUD, SERIAL_8N1, JW01_RX_PIN, JW01_TX_PIN);
  jw01StartTime = millis();

  // 语音模块串口 (UART1)
  Serial1.begin(VOICE_BAUD, SERIAL_8N1, VOICE_RX_PIN, VOICE_TX_PIN);
  initVoiceMap();

  // DHT11
  dht.begin();
  delay(100);
  readDHT();

  Serial.println("✓ 系统就绪，全部自动运行中");
  Serial.printf("  🎤 语音: 说\"你好小亚\"唤醒 | VOICERAW 诊断\n");
  Serial.printf("  📡 自动上报: 每%ds | REPORT OFF 关闭\n", reportInterval);
  Serial.printf("  💡 暗阈=%d%% 亮阈=%d%% | CO₂:%d-%dppm | 土壤下限=%d%% 上限=%d%%\n",
    brightnessMinPercent, brightnessMaxPercent, co2LowThreshold, co2HighThreshold,
    soilMinPercent, soilMaxPercent);
  Serial.printf("  LDR=%d%% | CO₂=%d | 土壤=%d%% | 温度=%.1f°C 湿度=%.1f%%\n\n",
    ldrPercent(), co2ppm, soilPercent(), temperature, humidity);

  ensureWiFi();
}

// ============================================================
void loop() {
  handleSerial();
  readJW01();
  readDHT();
  readVoice();
  autoReportTick();
  enforcePumpSafety();

  unsigned long now = millis();
  if (now - lastAutoTime < AUTO_INTERVAL) return;
  lastAutoTime = now;

  // ---- LED ----
  switch (ledMode) {
    case LED_AUTO:    handleLEDAuto();    break;
    case LED_BREATHE: handleLEDBreathe(); break;
    case LED_BLINK:   handleLEDBlink();   break;
    case LED_MANUAL:
      if (ledBrightness != ledTarget) {
        int s = FADE_STEP*3, d = ledTarget - ledBrightness;
        if (abs(d) < s) ledBrightness = ledTarget;
        else ledBrightness += (d>0)?s:-s;
        setLED(ledBrightness);
      }
      break;
    case LED_OFF: break;
  }

  // ---- 风扇 ----
  switch (fanMode) {
    case FAN_AUTO:   handleFANAuto(); break;
    case FAN_MANUAL:
      if (fanSpeed != fanTarget) {
        int s = FADE_STEP*4, d = fanTarget - fanSpeed;
        if (abs(d) < s) fanSpeed = fanTarget;
        else fanSpeed += (d>0)?s:-s;
        setFan(fanSpeed);
      }
      break;
    case FAN_OFF: break;
  }

  // ---- 水泵 ----
  switch (pumpMode) {
    case PUMP_AUTO:   handlePUMPAuto(); break;
    case PUMP_MANUAL:
      if (pumpSpeed != pumpTarget) {
        int s = FADE_STEP*4, d = pumpTarget - pumpSpeed;
        if (abs(d) < s) pumpSpeed = pumpTarget;
        else pumpSpeed += (d>0)?s:-s;
        setPump(pumpSpeed);
      }
      break;
    case PUMP_OFF: break;
  }

  handleNetTick();
}

// ===================== 硬件驱动 =====================
void setLED(int d)   { ledcWrite(LEDC_CH_LED, constrain(d, 0, PWM_MAX)); }
// 风扇: 三极管驱动反相 → PWM_MAX=停转, 0=全速
void setFan(int d)   { ledcWrite(LEDC_CH_FAN, PWM_MAX - constrain(d, 0, PWM_MAX)); }

void setPump(int d)  { ledcWrite(LEDC_CH_PUMP, constrain(d, 1, PWM_MAX)); }

int readLDR() {
  long sum = 0;
  for (int i = 0; i < LDR_SAMPLES; i++) { sum += analogRead(LDR_PIN); delayMicroseconds(200); }
  int raw = sum / LDR_SAMPLES;
  smoothLdr = SMOOTH_FACTOR * raw + (1-SMOOTH_FACTOR) * smoothLdr;
  return (int)smoothLdr;
}

int readSoil() {
  unsigned long now = millis();
  if (now - lastSoilTime < SOIL_INTERVAL) return (int)smoothSoil;
  lastSoilTime = now;
  long sum = 0;
  for (int i = 0; i < SOIL_SAMPLES; i++) { sum += analogRead(SOIL_PIN); delayMicroseconds(200); }
  int raw = sum / SOIL_SAMPLES;
  smoothSoil = SMOOTH_FACTOR * raw + (1-SMOOTH_FACTOR) * smoothSoil;
  return (int)smoothSoil;
}

void readDHT() {
  unsigned long now = millis();
  if (now - lastDhtTime < DHT_INTERVAL) return;
  lastDhtTime = now;
  float h = dht.readHumidity(), t = dht.readTemperature();
  if (!isnan(h)) humidity    = h;
  if (!isnan(t)) temperature = t;
  dhtOnline = !isnan(t) || !isnan(h);
}

// ===================== JW01 (单CO₂, 6字节帧) =====================
bool readJW01() {
  while (Serial2.available() >= JW01_PACKET_LEN) {
    uint8_t b0 = Serial2.read(); jw01BytesRcvd++;
    if (b0 != JW01_HEADER0) continue;
    if (!Serial2.available()) return false;
    uint8_t b1 = Serial2.read(); jw01BytesRcvd++;
    if (b1 != JW01_HEADER1) continue;
    uint8_t buf[4]; bool ok = true;
    for (int i = 0; i < 4; i++) {
      if (!Serial2.available()) { ok = false; break; }
      buf[i] = Serial2.read(); jw01BytesRcvd++;
    }
    if (!ok) return false;
    co2ppm = (buf[1] << 8) | buf[0];  // 小端序
    jw01Online = true;
    lastJw01Time = millis();
    return true;
  }
  return false;
}

// ===================== 语音模块读取 (AA 55 00 ID FB) =====================
bool readVoice() {
  if (Serial1.available() < VOICE_FRAME_LEN) return false;

  // 查找帧头 AA 55
  uint8_t b0 = Serial1.read();
  if (b0 != VOICE_HEADER0) { while (Serial1.available()) Serial1.read(); return false; }
  if (!Serial1.available()) return false;
  uint8_t b1 = Serial1.read();
  if (b1 != VOICE_HEADER1) return false;

  // 读取中间字节
  if (Serial1.available() < 3) return false;
  uint8_t b2 = Serial1.read();  // 固定 0x00
  uint8_t cmd = Serial1.read(); // 指令编号
  uint8_t b4 = Serial1.read();  // 固定 0xFB

  if (b4 != VOICE_FOOTER) return false;

  lastVoiceCmd = cmd;
  lastVoiceCmdTime = millis();
  dispatchVoice(cmd);
  return true;
}

// ===================== 语音指令分发 =====================
const char* actionName(VoiceAction a) {
  switch(a){
    case VA_AUTO:     return "自动模式";
    case VA_LED_ON:   return "打开灯";
    case VA_LED_OFF:  return "关闭灯";
    case VA_FAN_ON:   return "打开风扇";
    case VA_FAN_OFF:  return "关闭风扇";
    case VA_PUMP_ON:  return "打开水泵";
    case VA_PUMP_OFF: return "关闭水泵";
    case VA_STATUS:   return "状态报告";
    default:          return "未映射";
  }
}

// ===================== 语音模块播报 (ESP32 → 模块) =====================
// 协议: AA 55 00 ID FB  (与接收协议相同)
void voiceSpeak(int id) {
  uint8_t frame[5] = {0xAA, 0x55, 0x00, (uint8_t)id, 0xFB};
  Serial1.write(frame, 5);
}

void dispatchVoice(int cmd) {
  VoiceAction act = voiceMap[cmd];
  Serial.printf("\n🎤 语音指令: 0x%02X → %s\n", cmd, actionName(act));

  voiceSpeak(cmd);  // 让模块播报应答语 (如"好的，已开灯")

  switch (act) {
    case VA_AUTO:
      ledMode  = LED_AUTO;
      fanMode  = FAN_AUTO;
      pumpMode = PUMP_AUTO;
      break;
    case VA_LED_ON:
      if (ledMode == LED_OFF) ledBrightness = 0;
      ledMode  = LED_MANUAL;
      ledTarget = PWM_MAX;
      break;
    case VA_LED_OFF:
      ledMode  = LED_OFF;
      ledBrightness = 0;
      setLED(0);
      break;
    case VA_FAN_ON:
      if (fanMode == FAN_OFF) fanSpeed = 0;
      fanMode  = FAN_MANUAL;
      fanTarget = PWM_MAX;
      break;
    case VA_FAN_OFF:
      fanMode  = FAN_OFF;
      fanSpeed = 0;
      setFan(0);
      break;
    case VA_PUMP_ON:
      startPumpManual();
      break;
    case VA_PUMP_OFF:
      pumpMode = PUMP_OFF;
      stopPump();
      lastWaterTime = millis();
      break;
    case VA_STATUS:
      printStatus();
      return;
    default:
      return;
  }

  // 回显状态行
  int ldr = ldrPercent(), soil = soilPercent();
  Serial.printf("  → LED:%d%% 风扇:%d%% 水泵:%d%% | LDR:%d%% CO₂:%d 土壤:%d%% 温度:%.1f°C\n",
    ledBrightness*100/PWM_MAX, fanSpeed*100/PWM_MAX, pumpSpeed*100/PWM_MAX,
    ldr, co2ppm, soil, temperature);
}

// ===================== LED 自动补光 =====================
void handleLEDAuto() {
  int b = ldrPercent();
  if (b <= brightnessMinPercent) ledTarget = PWM_MAX;
  else if (b >= brightnessMaxPercent) ledTarget = 0;
  else { ledTarget = map(b, brightnessMinPercent, brightnessMaxPercent, PWM_MAX, 0); ledTarget = constrain(ledTarget, 0, PWM_MAX); }
  if (ledBrightness != ledTarget) {
    int s = FADE_STEP*2, d = ledTarget - ledBrightness;
    if (abs(d) < s) ledBrightness = ledTarget;
    else ledBrightness += (d>0)?s:-s;
    setLED(ledBrightness);
  }
}

// ===================== 风扇自动调速 (CO₂ + 温度) =====================
void handleFANAuto() {
  int fanByCO2 = 0, fanByTemp = 0;
  if (!jw01WarmedUp) {
    if (millis() - jw01StartTime >= JW01_WARMUP_MS) jw01WarmedUp = true;
  }
  if (!jw01WarmedUp) { fanByCO2 = 0; }
  else if (!jw01Online || (millis()-lastJw01Time > JW01_TIMEOUT)) { fanByCO2 = 0; jw01Online = false; }
  else if (co2ppm <= co2LowThreshold)   fanByCO2 = 0;
  else if (co2ppm >= co2HighThreshold)  fanByCO2 = PWM_MAX;
  else { fanByCO2 = map(co2ppm, co2LowThreshold, co2HighThreshold, 0, PWM_MAX); fanByCO2 = constrain(fanByCO2, 0, PWM_MAX); }

  if (dhtOnline && temperature >= tempLowThreshold) {
    if (temperature >= tempHighThreshold) fanByTemp = PWM_MAX;
    else { fanByTemp = map((int)(temperature*10), (int)(tempLowThreshold*10), (int)(tempHighThreshold*10), 0, PWM_MAX); fanByTemp = constrain(fanByTemp, 0, PWM_MAX); }
  }
  fanTarget = max(fanByCO2, fanByTemp);
  if (fanSpeed != fanTarget) {
    int s = FADE_STEP*4, d = fanTarget - fanSpeed;
    if (abs(d) < s) fanSpeed = fanTarget;
    else fanSpeed += (d>0)?s:-s;
    setFan(fanSpeed);
  }
}

// ===================== 水泵自动浇灌 =====================
void handlePUMPAuto() {
  int soil = soilPercent();
  unsigned long now = millis();

  if (!pumpRunning) {
    // 冷却期检查（0 表示不等待）
    if (pumpCooldownSeconds > 0 && now - lastWaterTime < (unsigned long)pumpCooldownSeconds * 1000UL) return;

    // 土壤过干 → 启动浇水
    if (soil <= soilMinPercent) {
      pumpTarget = PWM_MAX;     // 全速抽水
      pumpRunning = true;
      pumpStartTime = now;
      Serial.printf("💧 自动浇水开始 (土壤:%d%% ≤ 下限:%d%%)\n", soil, soilMinPercent);
    }
  }
  else {
    // 正在浇水 → 土壤够湿就停
    if (soil >= soilMaxPercent) {
      lastWaterTime = now;
      stopPump();
      Serial.printf("💧 浇水完成 (土壤:%d%% ≥ 上限:%d%%)\n", soil, soilMaxPercent);
    }
  }

  if (pumpSpeed != pumpTarget) {
    int s = FADE_STEP*4, d = pumpTarget - pumpSpeed;
    if (abs(d) < s) pumpSpeed = pumpTarget;
    else pumpSpeed += (d>0)?s:-s;
    setPump(pumpSpeed);
  }
}

// ===================== LED 动画 =====================
void handleLEDBreathe() {
  ledBrightness += fadeDir * FADE_STEP;
  if (ledBrightness >= PWM_MAX) { ledBrightness = PWM_MAX; fadeDir = -1; }
  else if (ledBrightness <= 0) { ledBrightness = 0; fadeDir = 1; }
  setLED(ledBrightness);
  delay(FADE_DELAY);
}
void handleLEDBlink() {
  unsigned long now = millis();
  if (now - lastBlinkTime >= BLINK_INTERVAL) {
    lastBlinkTime = now; blinkState = !blinkState;
    setLED(blinkState ? PWM_MAX : 0);
  }
}

// ===================== 串口命令 =====================
void handleSerial() {
  if (!Serial.available()) return;
  String cmd = Serial.readStringUntil('\n'); cmd.trim();
  String cu = cmd; cu.toUpperCase();

  // ---- LED ----
  if      (cu=="LED AUTO")    { ledMode=LED_AUTO; Serial.println("→ LED: 自动补光"); }
  else if (cu=="LED MANUAL")  { ledMode=LED_MANUAL; if(ledBrightness==0)ledTarget=2048; Serial.println("→ LED: 手动"); }
  else if (cu=="LED BREATHE") { ledMode=LED_BREATHE; fadeDir=1; Serial.println("→ LED: 呼吸灯"); }
  else if (cu=="LED BLINK")   { ledMode=LED_BLINK; blinkState=false; lastBlinkTime=millis(); Serial.println("→ LED: 闪烁"); }
  else if (cu=="LED OFF")     { ledMode=LED_OFF; ledBrightness=0; setLED(0); Serial.println("→ LED: 关闭"); }
  else if (cu=="LED ON")      { ledMode=LED_MANUAL; ledTarget=(ledBrightness>0)?ledBrightness:2048; Serial.println("→ LED: 开启"); }

  // ---- 风扇 ----
  else if (cu=="FAN AUTO")    { fanMode=FAN_AUTO; Serial.println("→ 风扇: 自动"); }
  else if (cu=="FAN MANUAL")  { fanMode=FAN_MANUAL; if(fanSpeed==0)fanTarget=2048; Serial.println("→ 风扇: 手动"); }
  else if (cu=="FAN OFF")     { fanMode=FAN_OFF; fanSpeed=0; setFan(0); Serial.println("→ 风扇: 关闭"); }
  else if (cu=="FAN ON")      { fanMode=FAN_MANUAL; fanTarget=(fanSpeed>0)?fanSpeed:2048; Serial.println("→ 风扇: 开启"); }

  // ---- 水泵 ----
  else if (cu=="PUMP AUTO")   { pumpMode=PUMP_AUTO; Serial.println("→ 水泵: 自动浇灌"); }
  else if (cu=="PUMP MANUAL") {
    if (pumpRunning) pumpMode=PUMP_MANUAL;
    else startPumpManual(pumpSpeed>0?pumpSpeed:2048);
    Serial.println("→ 水泵: 手动");
  }
  else if (cu=="PUMP OFF")    { pumpMode=PUMP_OFF; stopPump(); lastWaterTime=millis(); Serial.println("→ 水泵: 关闭"); }
  else if (cu=="PUMP ON")     { startPumpManual(); Serial.println("→ 水泵: 开启(全速)"); }

  // ---- LED阈值（百分比）----
  else if (cu.startsWith("SET DARK ")) {
    int v=cmd.substring(9).toInt();
    if(v>=0&&v<brightnessMaxPercent){brightnessMinPercent=v;Serial.printf("→ 暗阈值:%d%%\n",brightnessMinPercent);}
    else Serial.printf("✗ 须<%d且≥0\n",brightnessMaxPercent);
  }
  else if (cu.startsWith("SET BRIGHT ")) {
    int v=cmd.substring(11).toInt();
    if(v>brightnessMinPercent&&v<=100){brightnessMaxPercent=v;Serial.printf("→ 亮阈值:%d%%\n",brightnessMaxPercent);}
    else Serial.printf("✗ 须>%d且≤100\n",brightnessMinPercent);
  }

  // ---- CO₂阈值 ----
  else if (cu.startsWith("SET CO2LOW ")) {
    int v=cmd.substring(11).toInt();
    if(v<co2HighThreshold&&v>=0){co2LowThreshold=v;Serial.printf("→ CO₂低阈:%dppm\n",co2LowThreshold);}
    else Serial.printf("✗ 须<%d且≥0\n",co2HighThreshold);
  }
  else if (cu.startsWith("SET CO2HIGH ")) {
    int v=cmd.substring(12).toInt();
    if(v>co2LowThreshold){co2HighThreshold=v;Serial.printf("→ CO₂高阈:%dppm\n",co2HighThreshold);}
    else Serial.printf("✗ 须>%d\n",co2LowThreshold);
  }

  // ---- 温度阈值 ----
  else if (cu.startsWith("SET TEMPLOW ")) {
    float v=cmd.substring(12).toFloat();
    if(v<tempHighThreshold&&v>=0){tempLowThreshold=v;Serial.printf("→ 温度低阈:%.1f°C\n",tempLowThreshold);}
    else Serial.printf("✗ 须<%.0f且≥0\n",tempHighThreshold);
  }
  else if (cu.startsWith("SET TEMPHIGH ")) {
    float v=cmd.substring(13).toFloat();
    if(v>tempLowThreshold){tempHighThreshold=v;Serial.printf("→ 温度高阈:%.1f°C\n",tempHighThreshold);}
    else Serial.printf("✗ 须>%.0f\n",tempLowThreshold);
  }

  // ---- 土壤阈值（百分比，越大越湿）----
  else if (cu.startsWith("SET DRY ")) {
    int v=cmd.substring(8).toInt();
    if(v>=0&&v<soilMaxPercent){soilMinPercent=v;Serial.printf("→ 浇水下限:%d%%\n",soilMinPercent);}
    else Serial.printf("✗ 须<%d且≥0\n",soilMaxPercent);
  }
  else if (cu.startsWith("SET WET ")) {
    int v=cmd.substring(8).toInt();
    if(v>soilMinPercent&&v<=100){soilMaxPercent=v;Serial.printf("→ 浇水上限:%d%%\n",soilMaxPercent);}
    else Serial.printf("✗ 须>%d且≤100\n",soilMinPercent);
  }

  // ---- 浇水安全参数（秒）----
  else if (cu.startsWith("SET PUMPRUN ")) {
    int v=cmd.substring(12).toInt();
    if(v>=5&&v<=3600){pumpMaxRunSeconds=v;Serial.printf("→ 单次最长浇水:%ds\n",pumpMaxRunSeconds);}
    else Serial.println("✗ 须在 5~3600 秒");
  }
  else if (cu.startsWith("SET PUMPCD ")) {
    int v=cmd.substring(11).toInt();
    if(v>=0&&v<=86400){pumpCooldownSeconds=v;Serial.printf("→ 浇水冷却:%ds\n",pumpCooldownSeconds);}
    else Serial.println("✗ 须在 0~86400 秒");
  }

  // ---- 综合 ----
  else if (cu=="STATUS"||cu=="INFO") printStatus();
  else if (cu=="HELP"||cu=="?")      printHelp();
  else if (cu=="AUTO")               { ledMode=LED_AUTO; fanMode=FAN_AUTO; pumpMode=PUMP_AUTO; Serial.println("→ 全部自动模式"); }

  // ---- 自动上报 ----
  else if (cu=="REPORT ON")  { autoReport=true;  Serial.printf("→ 自动上报: 开启 (每%ds)\n",reportInterval); }
  else if (cu=="REPORT OFF") { autoReport=false; Serial.println("→ 自动上报: 关闭"); }
  else if (cu.startsWith("SET REPORT ")) {
    int v=cmd.substring(11).toInt();
    if(v>=5&&v<=3600){reportInterval=v;Serial.printf("→ 上报间隔: %ds\n",reportInterval);}
    else Serial.println("✗ 间隔范围 5~3600 秒");
  }

  // ---- 手动转速 ----
  else if (cu.startsWith("LED ")) {
    int v=cmd.substring(4).toInt();
    if(v>=0&&v<=100){ledMode=LED_MANUAL;ledTarget=map(v,0,100,0,PWM_MAX);Serial.printf("→ LED:%d%%\n",v);}
  }
  else if (cu.startsWith("FAN ")) {
    int v=cmd.substring(4).toInt();
    if(v>=0&&v<=100){fanMode=FAN_MANUAL;fanTarget=map(v,0,100,0,PWM_MAX);Serial.printf("→ 风扇:%d%%\n",v);}
  }
  else if (cu.startsWith("PUMP ")) {
    int v=cmd.substring(5).toInt();
    if(v>=0&&v<=100){
      int target=map(v,0,100,0,PWM_MAX);
      if(v==0){pumpMode=PUMP_MANUAL;stopPump();lastWaterTime=millis();}
      else if(!pumpRunning) startPumpManual(target);
      else {pumpMode=PUMP_MANUAL;pumpTarget=target;}
      Serial.printf("→ 水泵:%d%%\n",v);
    }
  }

  // ---- 诊断 ----
  else if (cu=="SOIL"||cu=="MOISTURE") {
    int s=soilPercent();
    Serial.printf("🌱 土壤湿度: %d%%  [下限:%d%% 上限:%d%%]\n",s,soilMinPercent,soilMaxPercent);
  }
  else if (cu=="TEMP"||cu=="DHT") {
    readDHT();
    if(dhtOnline) Serial.printf("🌡️ 温度:%.1f°C  💧 湿度:%.1f%%\n",temperature,humidity);
    else Serial.println("✗ DHT11 离线");
  }
  else if (cu=="JW01RAW") {
    Serial.println(">>> JW01 原始数据 (3秒)...");
    unsigned long s=millis(); int n=0;
    while(millis()-s<3000){
      if(Serial2.available()){uint8_t b=Serial2.read();jw01BytesRcvd++;
        if(b==JW01_HEADER0)Serial.print("[");
        Serial.printf("%02X ",b);
        if(b==JW01_HEADER0)Serial.print("]");
        if(++n%16==0)Serial.println();
      }
    }
    Serial.printf("\n>>> 共%d字节\n",n);
  }

  // ---- 语音播报测试 ----
  else if (cu.startsWith("VOICE SAY ")) {
    int id = cmd.substring(10).toInt();
    voiceSpeak(id);
    Serial.printf("→ 已发送播报指令: AA 55 00 %02X FB\n", id);
  }

  // ---- 语音指令映射 ----
  else if (cu=="VOICE LIST") {
    Serial.println("  语音指令映射表 (ID → 动作):");
    Serial.println("  ─────────────────────────");
    for (int i=0; i<256; i++) {
      if (voiceMap[i] != VA_NONE) {
        Serial.printf("  0x%02X → %s\n", i, actionName(voiceMap[i]));
      }
    }
    Serial.println("  ─────────────────────────");
    Serial.println("  修改: VOICE MAP <ID> <动作>");
    Serial.println("  动作: AUTO/LED_ON/LED_OFF/FAN_ON/FAN_OFF/PUMP_ON/PUMP_OFF/STATUS/NONE");
  }
  else if (cu.startsWith("VOICE MAP ")) {
    // 格式: VOICE MAP 04 LED_ON
    String rest = cmd.substring(10); rest.trim();
    int sp = rest.indexOf(' ');
    if (sp < 0) { Serial.println("✗ 格式: VOICE MAP <ID> <动作>"); }
    else {
      int id = rest.substring(0, sp).toInt();
      String actStr = rest.substring(sp+1); actStr.trim(); actStr.toUpperCase();
      VoiceAction a = VA_NONE;
      if      (actStr=="AUTO")     a=VA_AUTO;
      else if (actStr=="LED_ON")   a=VA_LED_ON;
      else if (actStr=="LED_OFF")  a=VA_LED_OFF;
      else if (actStr=="FAN_ON")   a=VA_FAN_ON;
      else if (actStr=="FAN_OFF")  a=VA_FAN_OFF;
      else if (actStr=="PUMP_ON")  a=VA_PUMP_ON;
      else if (actStr=="PUMP_OFF") a=VA_PUMP_OFF;
      else if (actStr=="STATUS")   a=VA_STATUS;
      else if (actStr=="NONE")     a=VA_NONE;
      else { Serial.printf("✗ 未知动作: %s\n", actStr.c_str()); a=VA_NONE; }
      if (a!=VA_NONE || actStr=="NONE") {
        voiceMap[id] = a;
        Serial.printf("→ 语音映射: 0x%02X → %s\n", id, actionName(a));
      }
    }
  }

  // ---- 语音模块诊断 ----
  else if (cu=="VOICERAW") {
    Serial.println(">>> 语音模块原始数据 (3秒)...");
    unsigned long s=millis(); int n=0;
    while(millis()-s<3000){
      if(Serial1.available()){uint8_t b=Serial1.read();
        if(b==VOICE_HEADER0)Serial.print("[");
        Serial.printf("%02X ",b);
        if(b==VOICE_HEADER0)Serial.print("]");
        if(++n%16==0)Serial.println();
      }
    }
    Serial.printf("\n>>> 共%d字节\n",n);
  }

  // ---- 纯数字 = LED ----
  else {
    int v=cmd.toInt();
    if(v>=0&&v<=100&&cmd.length()>0){ledMode=LED_MANUAL;ledTarget=map(v,0,100,0,PWM_MAX);Serial.printf("→ LED:%d%%\n",v);}
    else if(cmd.length()>0) Serial.println("? 未知命令。输入 HELP");
  }
}

// ===================== STATUS =====================
void printStatus() {
  int ldr=ldrPercent(), soil=soilPercent();
  readDHT();

  auto modeName = [](int m, const char** names)->const char*{return names[m];};
  const char* ledN[]={"自动补光","手动","呼吸灯","闪烁","关闭"};
  const char* fanN[]={"自动调速","手动","关闭"};
  const char* pumpN[]={"自动浇灌","手动","关闭"};

  const char* jw01S;
  if(!jw01WarmedUp){int r=(JW01_WARMUP_MS-(millis()-jw01StartTime))/1000;
    static char buf[20];snprintf(buf,sizeof(buf),"预热..%ds",r>0?r:0);jw01S=buf;}
  else jw01S=jw01Online?"在线✓":"离线✗";

  const char* pumpS;
  if(pumpMode==PUMP_OFF) pumpS="关闭";
  else if(pumpRunning) {static char pbuf[20];snprintf(pbuf,sizeof(pbuf),"运行中 %lus",(millis()-pumpStartTime)/1000);pumpS=pbuf;}
  else {
    unsigned long cd=(unsigned long)pumpCooldownSeconds*1000UL-(millis()-lastWaterTime);
    if(cd>0&&cd<(unsigned long)pumpCooldownSeconds*1000UL){static char cbuf[20];snprintf(cbuf,sizeof(cbuf),"冷却..%lus",cd/1000);pumpS=cbuf;}
    else pumpS="待命";
  }

  Serial.println("\n╔══════════════════════════════════════╗");
  Serial.println("║     智能环境控制系统 v3.0             ║");
  Serial.println("╠══════════════════════════════════════╣");
  Serial.printf("║ 💡 LED: %s  亮度:%3.0f%%\n",ledN[ledMode],ledBrightness/(float)PWM_MAX*100);
  Serial.printf("║    环境光:%d%% [暗:%d%% 亮:%d%%]\n",ldr,brightnessMinPercent,brightnessMaxPercent);
  Serial.println("╠══════════════════════════════════════╣");
  Serial.printf("║ 🌬️ 风扇: %s  转速:%3.0f%%\n",fanN[fanMode],fanSpeed/(float)PWM_MAX*100);
  Serial.printf("║    CO₂:%dppm TVOC:%d 甲醛:%d [%s]\n",co2ppm,tvocPpb,ch2oPpb,jw01S);
  Serial.println("╠══════════════════════════════════════╣");
  Serial.printf("║ 🌡️ DHT11: %s  温度:%.1f°C  湿度:%.1f%%\n",dhtOnline?"在线✓":"离线✗",temperature,humidity);
  Serial.printf("║    温控:%d~%d°C\n",(int)tempLowThreshold,(int)tempHighThreshold);
  Serial.println("╠══════════════════════════════════════╣");
  Serial.printf("║ 💧 水泵: %s  [%s]\n",pumpN[pumpMode],pumpS);
  Serial.printf("║    土壤:%d%% [下限:%d%% 上限:%d%%] 转速:%3.0f%%\n",soil,soilMinPercent,soilMaxPercent,pumpSpeed/(float)PWM_MAX*100);
  Serial.println("╠══════════════════════════════════════╣");
  Serial.printf("║ 引脚:LED→%d LDR→%d FAN→%d DHT→%d\n",LED_PIN,LDR_PIN,FAN_PIN,DHT_PIN);
  Serial.printf("║      JW01→%d/%d PUMP→%d/%d SOIL→%d\n",JW01_RX_PIN,JW01_TX_PIN,PUMP_INA,PUMP_INB,SOIL_PIN);
  Serial.printf("║      语音→RX%d/TX%d\n",VOICE_RX_PIN,VOICE_TX_PIN);
  if (lastVoiceCmd >= 0) {
    const char* vn="?";
    switch(lastVoiceCmd){case 3:vn="自动";break;case 4:vn="开灯";break;case 5:vn="关灯";break;case 6:vn="开风扇";break;case 7:vn="关风扇";break;case 8:vn="开水泵";break;case 9:vn="关水泵";break;case 0xA:vn="状态";break;}
    Serial.printf("║     上次语音: 0x%02X(%s) %lums前\n",lastVoiceCmd,vn,millis()-lastVoiceCmdTime);
  }
  Serial.println("╚══════════════════════════════════════╝\n");
}

// ===================== HELP =====================
void printHelp() {
  Serial.println("\n==============================================");
  Serial.println("  智能环境控制系统 v3.0");
  Serial.println("  LED补光 | CO₂排风 | 温湿度 | 自动浇灌");
  Serial.println("==============================================");
  Serial.println("  【LED】         【风扇】        【水泵】");
  Serial.println("  LED AUTO        FAN AUTO       PUMP AUTO");
  Serial.println("  LED 0~100       FAN 0~100      PUMP 0~100");
  Serial.println("  LED ON/OFF      FAN ON/OFF     PUMP ON/OFF");
  Serial.println("  LED BREATHE     LED BLINK");
  Serial.println("  ----------------------------------------");
  Serial.println("  【阈值】                    【诊断】");
  Serial.println("  SET DARK/BRIGHT <0-100>     STATUS   全状态");
  Serial.println("  SET CO2LOW/CO2HIGH <ppm>    SOIL     土壤湿度");
  Serial.println("  SET TEMPLOW/TEMPHIGH <°C>   TEMP     温湿度");
  Serial.println("  SET DRY/WET <0-100>         JW01RAW  原始数据");
  Serial.println("  SET PUMPRUN <秒>            VOICERAW 语音数据");
  Serial.println("  SET PUMPCD <秒>");
  Serial.println("  AUTO 全部自动               VOICE LIST  查看映射");
  Serial.println("  REPORT ON/OFF               VOICE SAY <ID> 测试播报");
  Serial.println("  SET REPORT <秒>");
  Serial.println("==============================================\n");
}

// ============================================================
//  定时自动上报 (每 reportInterval 秒输出一行摘要)
// ============================================================
void autoReportTick() {
  if (!autoReport) return;

  unsigned long now = millis();
  if (now - lastReportTime < (unsigned long)reportInterval * 1000) return;
  lastReportTime = now;

  int ldr  = ldrPercent();
  int soil = soilPercent();

  // 用长度计算对齐，兼容中文终端
  Serial.println("──────────────────────────────────────────────────");

  // 第1行：LED + LDR
  int ledPct = (int)(ledBrightness / (float)PWM_MAX * 100);
  Serial.printf("  💡 亮度:%3d%%  环境光:%-4d  [%s]\n",
    ledPct, ldr,
    ledMode == LED_AUTO    ? "自动补光" :
    ledMode == LED_MANUAL  ? "手动" :
    ledMode == LED_BREATHE ? "呼吸灯" :
    ledMode == LED_BLINK   ? "闪烁" : "关闭");

  // 第2行：风扇 + CO₂ + 温度
  int fanPct = (int)(fanSpeed / (float)PWM_MAX * 100);
  Serial.printf("  🌬️ 转速:%3d%%  CO₂:%-4dppm  温度:%.1f°C  [%s]\n",
    fanPct, co2ppm, temperature,
    fanMode == FAN_AUTO   ? "自动" :
    fanMode == FAN_MANUAL ? "手动" : "关闭");

  // 第3行：水泵 + 土壤 + 湿度
  int pumpPct = (int)(pumpSpeed / (float)PWM_MAX * 100);
  const char* pumpState;
  if (pumpMode == PUMP_OFF) pumpState = "关闭";
  else if (pumpRunning)     pumpState = "▶浇水中";
  else {
    unsigned long cd = (unsigned long)pumpCooldownSeconds*1000UL - (millis() - lastWaterTime);
    pumpState = (cd > 0 && cd < (unsigned long)pumpCooldownSeconds*1000UL) ? "冷却中" : "待命";
  }
  Serial.printf("  💧 水泵:%3d%%  土壤:%-4d  湿度:%.1f%%  [%s]\n",
    pumpPct, soil, humidity, pumpState);

  // 第4行：JW01 状态 + 运行时长
  const char* jw;
  if (!jw01WarmedUp) {
    int rem = (JW01_WARMUP_MS - (millis() - jw01StartTime)) / 1000;
    static char jb[16];
    snprintf(jb, sizeof(jb), "预热%ds", rem > 0 ? rem : 0);
    jw = jb;
  } else { jw = jw01Online ? "✓" : "✗离线"; }
  Serial.printf("  📊 JW01:%s  运行:%lus\n",
    jw, millis() / 1000);

  Serial.println("──────────────────────────────────────────────────");

  // ---- 事件通知 (变化超过阈值时打印) ----
  if (abs(co2ppm - lastReportedCO2) > 300 && co2ppm > 1000) {
    Serial.printf("  ⚠️ CO₂ 飙升: %d → %d ppm!\n", lastReportedCO2, co2ppm);
  }
  if (abs(ldr - lastReportedLDR) > 20) {
    Serial.printf("  💡 光线突变: %d%% → %d%%\n", lastReportedLDR, ldr);
  }
  if (abs(soil - lastReportedSoil) > 15) {
    Serial.printf("  🌱 土壤湿度变化: %d%% → %d%%\n", lastReportedSoil, soil);
  }
  if (!lastPumpRunning && pumpRunning) {
    Serial.printf("  💧>>> 水泵启动! 土壤:%d\n", soil);
  }
  if (lastPumpRunning && !pumpRunning) {
    Serial.printf("  💧<<< 水泵停止! 土壤:%d\n", soil);
  }

  lastReportedCO2  = co2ppm;
  lastReportedLDR  = ldr;
  lastReportedSoil = soil;
  lastPumpRunning  = pumpRunning;
}
