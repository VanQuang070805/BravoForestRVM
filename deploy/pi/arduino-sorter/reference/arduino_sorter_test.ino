/*
  Test AI + Arduino cho may phan loai.
  Nhan lenh tu Python:
    MOTOR:FORWARD | MOTOR:REVERSE | MOTOR:STOP
    SERVO:LEFT | SERVO:RIGHT
  Gui trang thai cam bien:
    ULTRASONIC:0/1, PROXIMITY:0/1
*/

#include <Servo.h>

const byte MOTOR_IN1 = 8;
const byte MOTOR_IN2 = 9;
const byte SERVO_PIN = 6;
const byte PROXIMITY_PIN = 5;  // OUT cua cam bien kim loai
const byte TRIG_PIN = 3;       // SRF05 TRIG
const byte ECHO_PIN = 4;       // SRF05 ECHO

// <= gia tri nay la co vat o cam bien sieu am. Pi gui SET:DISTANCE_CM:<so> theo
// ULTRASONIC_DISTANCE_CM trong deploy/pi/.env moi lan Arduino khoi dong.
float stopDistanceCm = 15;
const float MIN_STOP_DISTANCE_CM = 3;
const float MAX_STOP_DISTANCE_CM = 60;

// Sua lai neu huong lap dat servo cua ban nguoc.
const int SERVO_CENTER = 90;
const int SERVO_LEFT = 180;
const int SERVO_RIGHT = 0;
// Thoi gian servo giu o phia phan loai de vat roi het; Pi gui SET:SERVO_HOLD_MS:<ms>.
unsigned long servoHoldMs = 1200;
const unsigned long SERVO_RETURN_MS = 400;
// Sau khi giu, hat them mot nhip: lui servoFlickDeg ve phia giua roi bat ra lai de vat
// roi han. Pi gui SET:SERVO_FLICK_DEG:<do>; 0 la tat.
int servoFlickDeg = 0;
const unsigned long SERVO_FLICK_STEP_MS = 300;
const unsigned long ULTRASONIC_DEBOUNCE_MS = 150;
const unsigned long PROXIMITY_DEBOUNCE_MS = 60;
// Kim loai doc moi 20 ms (lay mau da so) de nhay; sieu am cach nhau >= 60 ms de
// tieng vong lan truoc khong lam sai lan do sau.
const unsigned long PROXIMITY_PERIOD_MS = 20;
const unsigned long ULTRASONIC_PERIOD_MS = 60;
const byte PROXIMITY_SAMPLES = 15;
// 6000 us ~ 1 m: du cho vung phat hien toi da 60 cm, khong chan vong lap 30 ms nhu truoc.
const unsigned long ECHO_TIMEOUT_US = 6000;

// LJ12A3-4-Z/BX (NPN thuong mo) keo chan xuong LOW khi co kim loai.
// Cap nguon 12V cho cam bien thi BAT BUOC noi GND nguon 12V voi GND Arduino.
const bool PROXIMITY_ACTIVE_LEVEL = LOW;

Servo gateServo;
bool lastUltrasonic = false;
bool lastProximity = false;
bool rawUltrasonic = false;
bool rawProximity = false;
unsigned long rawUltrasonicChangedMs = 0;
unsigned long rawProximityChangedMs = 0;
unsigned long lastProximityReadMs = 0;
unsigned long lastUltrasonicReadMs = 0;
float recentDistances[3] = {999.0, 999.0, 999.0};
byte distanceIndex = 0;
String activeServoDirection = "";

enum ServoPhase { SERVO_IDLE, SERVO_HOLDING, SERVO_FLICK_BACK, SERVO_FLICK_OUT, SERVO_RETURNING };
int activeServoTarget = SERVO_CENTER;
ServoPhase servoPhase = SERVO_IDLE;
unsigned long servoPhaseStartedMs = 0;

float readDistanceCm() {
  digitalWrite(TRIG_PIN, LOW);
  delayMicroseconds(2);
  digitalWrite(TRIG_PIN, HIGH);
  delayMicroseconds(10);
  digitalWrite(TRIG_PIN, LOW);

  unsigned long duration = pulseIn(ECHO_PIN, HIGH, ECHO_TIMEOUT_US);
  if (duration == 0) return 999.0; // Khong co echo: xem nhu khong co vat
  return duration * 0.0343 / 2.0;
}

// Trung vi 3 lan do gan nhat: bo mot lan doi sai do mat chai cong phan xa lech.
float medianDistanceCm(float latest) {
  recentDistances[distanceIndex] = latest;
  distanceIndex = (distanceIndex + 1) % 3;
  float a = recentDistances[0], b = recentDistances[1], c = recentDistances[2];
  return max(min(a, b), min(max(a, b), c));
}

// Lay mau nhieu lan; chi can >= 1/3 so mau o muc "co kim loai" de nhay voi lon
// di qua nhanh, van loai duoc gai nhieu le te.
bool sampleProximity() {
  byte active = 0;
  for (byte i = 0; i < PROXIMITY_SAMPLES; i++) {
    if (digitalRead(PROXIMITY_PIN) == PROXIMITY_ACTIVE_LEVEL) active++;
    delayMicroseconds(150);
  }
  return active * 3 >= PROXIMITY_SAMPLES;
}

void motorStop() {
  digitalWrite(MOTOR_IN1, LOW);
  digitalWrite(MOTOR_IN2, LOW);
}

void motorForward() {
  digitalWrite(MOTOR_IN1, HIGH);
  digitalWrite(MOTOR_IN2, LOW);
}

void motorReverse() {
  digitalWrite(MOTOR_IN1, LOW);
  digitalWrite(MOTOR_IN2, HIGH);
}

void startServoMove(int targetAngle, const char* direction) {
  if (servoPhase != SERVO_IDLE) return;
  gateServo.write(targetAngle);
  activeServoTarget = targetAngle;
  activeServoDirection = direction;
  servoPhase = SERVO_HOLDING;
  servoPhaseStartedMs = millis();
  Serial.print("SERVO:START:");
  Serial.println(direction);
}

void moveServoPhase(int angle, ServoPhase next) {
  gateServo.write(angle);
  servoPhase = next;
  servoPhaseStartedMs = millis();
}

void updateServo() {
  unsigned long elapsed = millis() - servoPhaseStartedMs;
  if (servoPhase == SERVO_HOLDING && elapsed >= servoHoldMs) {
    if (servoFlickDeg > 0) {
      // Lui ve phia giua servoFlickDeg do (180 -> 135, 0 -> 45 voi 45 do).
      int back = activeServoTarget > SERVO_CENTER
        ? max(SERVO_CENTER, activeServoTarget - servoFlickDeg)
        : min(SERVO_CENTER, activeServoTarget + servoFlickDeg);
      moveServoPhase(back, SERVO_FLICK_BACK);
    } else {
      moveServoPhase(SERVO_CENTER, SERVO_RETURNING);
    }
  } else if (servoPhase == SERVO_FLICK_BACK && elapsed >= SERVO_FLICK_STEP_MS) {
    moveServoPhase(activeServoTarget, SERVO_FLICK_OUT);
  } else if (servoPhase == SERVO_FLICK_OUT && elapsed >= SERVO_FLICK_STEP_MS) {
    moveServoPhase(SERVO_CENTER, SERVO_RETURNING);
  } else if (servoPhase == SERVO_RETURNING && elapsed >= SERVO_RETURN_MS) {
    servoPhase = SERVO_IDLE;
    Serial.print("SERVO:DONE:");
    Serial.println(activeServoDirection);
    activeServoDirection = "";
  }
}

// Chan doan khi lap dat: khoang cach sieu am va so mau kim loai dang o muc "co kim loai".
void printStatus() {
  byte active = 0;
  for (byte i = 0; i < PROXIMITY_SAMPLES; i++) {
    if (digitalRead(PROXIMITY_PIN) == PROXIMITY_ACTIVE_LEVEL) active++;
    delayMicroseconds(150);
  }
  Serial.print("STATUS:distance_cm=");
  Serial.print(readDistanceCm(), 1);
  Serial.print(",proximity_active=");
  Serial.print(active);
  Serial.print("/");
  Serial.println(PROXIMITY_SAMPLES);
}

void processCommand(String command) {
  command.trim();
  if (command == "MOTOR:FORWARD") motorForward();
  else if (command == "MOTOR:REVERSE") motorReverse();
  else if (command == "MOTOR:STOP") motorStop();
  else if (command == "SERVO:LEFT") startServoMove(SERVO_LEFT, "LEFT");
  else if (command == "SERVO:RIGHT") startServoMove(SERVO_RIGHT, "RIGHT");
  else if (command == "STATUS") printStatus();
  else if (command.startsWith("SET:DISTANCE_CM:")) {
    float requested = command.substring(16).toFloat();
    if (requested >= MIN_STOP_DISTANCE_CM && requested <= MAX_STOP_DISTANCE_CM) stopDistanceCm = requested;
    Serial.print("CONFIG:DISTANCE_CM:");
    Serial.println(stopDistanceCm, 1);
  }
  else if (command.startsWith("SET:SERVO_HOLD_MS:")) {
    long requested = command.substring(18).toInt();
    if (requested >= 200 && requested <= 5000) servoHoldMs = (unsigned long)requested;
    Serial.print("CONFIG:SERVO_HOLD_MS:");
    Serial.println(servoHoldMs);
  }
  else if (command.startsWith("SET:SERVO_FLICK_DEG:")) {
    int requested = command.substring(20).toInt();
    if (requested >= 0 && requested <= 90) servoFlickDeg = requested;
    Serial.print("CONFIG:SERVO_FLICK_DEG:");
    Serial.println(servoFlickDeg);
  }
  else {
    Serial.print("UNKNOWN:");
    Serial.println(command);
  }
}

void readSerialCommands() {
  static String command = "";
  while (Serial.available()) {
    char incoming = (char)Serial.read();
    if (incoming == '\n' || incoming == '\r') {
      if (command.length() > 0) {
        processCommand(command);
        command = "";
      }
    } else if (command.length() < 40) {
      command += incoming;
    }
  }
}

void reportSensors() {
  unsigned long now = millis();

  if (now - lastUltrasonicReadMs >= ULTRASONIC_PERIOD_MS) {
    lastUltrasonicReadMs = now;
    bool sampledUltrasonic = medianDistanceCm(readDistanceCm()) <= stopDistanceCm;
    if (sampledUltrasonic != rawUltrasonic) {
      rawUltrasonic = sampledUltrasonic;
      rawUltrasonicChangedMs = millis();
    }
  }
  if (now - lastProximityReadMs >= PROXIMITY_PERIOD_MS) {
    lastProximityReadMs = now;
    bool sampledProximity = sampleProximity();
    if (sampledProximity != rawProximity) {
      rawProximity = sampledProximity;
      rawProximityChangedMs = millis();
    }
  }

  now = millis();
  if (rawUltrasonic != lastUltrasonic && now - rawUltrasonicChangedMs >= ULTRASONIC_DEBOUNCE_MS) {
    lastUltrasonic = rawUltrasonic;
    Serial.print("ULTRASONIC:");
    Serial.println(lastUltrasonic ? 1 : 0);
  }
  if (rawProximity != lastProximity && now - rawProximityChangedMs >= PROXIMITY_DEBOUNCE_MS) {
    lastProximity = rawProximity;
    Serial.print("PROXIMITY:");
    Serial.println(lastProximity ? 1 : 0);
  }
}

void setup() {
  pinMode(MOTOR_IN1, OUTPUT);
  pinMode(MOTOR_IN2, OUTPUT);
  pinMode(TRIG_PIN, OUTPUT);
  pinMode(ECHO_PIN, INPUT);
  pinMode(PROXIMITY_PIN, INPUT_PULLUP);

  motorStop();
  gateServo.attach(SERVO_PIN);
  gateServo.write(SERVO_CENTER);
  Serial.begin(115200);

  // Gui trang thai ban dau de Python khong phai cho den khi cam bien doi.
  rawUltrasonic = readDistanceCm() <= stopDistanceCm;
  rawProximity = sampleProximity();
  lastUltrasonic = rawUltrasonic;
  lastProximity = rawProximity;
  Serial.print("ULTRASONIC:"); Serial.println(lastUltrasonic ? 1 : 0);
  Serial.print("PROXIMITY:"); Serial.println(lastProximity ? 1 : 0);
  Serial.println("READY");
}

void loop() {
  readSerialCommands();
  reportSensors();
  updateServo();
}
