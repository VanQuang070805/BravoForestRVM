#!/usr/bin/env python3
"""BravoForest Raspberry Pi vision and Arduino controller."""

from __future__ import annotations

import json
import logging
import os
import sqlite3
import sys
import threading
import time
import uuid
from dataclasses import dataclass
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Callable
from urllib.parse import urlsplit

import cv2
import requests
import serial
from serial.tools import list_ports
from ultralytics import YOLO


LOG = logging.getLogger("bravoforest-controller")
VALID_LABELS = {"clean_pet": "PET", "can": "CAN"}
CONTAINER_LABELS = {"clean_pet", "dirty_pet", "can"}
# Nhãn suy ra (không phải class của model): chai sạch có nắp vặn sát thân chai.
CAPPED_PET_LABEL = "pet_with_cap"
REJECT_REASONS = {
    "dirty_pet": "Chai bẩn hoặc còn nhãn",
    CAPPED_PET_LABEL: "Chai còn nắp",
    "bottle_cap": "Nắp chai rời",
}
SERVO_DIRECTIONS = {"LEFT", "RIGHT"}
HARDWARE_TEST_SESSION_ID = "hardware-test"


def env_bool(name: str, default: bool = False) -> bool:
    value = os.getenv(name)
    return default if value is None else value.strip().lower() in {"1", "true", "yes", "on"}


@dataclass(frozen=True)
class Config:
    camera_only: bool
    ai_only: bool
    hardware_test: bool
    api_url: str
    machine_id: int
    api_key: str
    pet_rule_id: int
    can_rule_id: int
    model_path: Path
    serial_port: str
    serial_baud: int
    arduino_protocol: str
    camera_backend: str
    camera_device: str
    camera_index: int
    camera_width: int
    camera_height: int
    confidence: float
    image_size: int
    inference_fps: float
    stable_frames: int
    clear_frames: int
    show_preview: bool
    preview_mode: str
    preview_port: int
    state_db: Path
    servo_pet_direction: str
    servo_can_direction: str
    proximity_invert: bool
    ultrasonic_hold_seconds: float
    ultrasonic_dropout_seconds: float
    proximity_debounce_seconds: float
    ultrasonic_distance_cm: float
    proximity_memory_seconds: float
    sensor_confirm_timeout_seconds: float
    servo_hold_ms: int
    servo_flick_deg: int
    reject_run_on_seconds: float
    reject_timeout_seconds: float

    @classmethod
    def from_environment(cls) -> "Config":
        controller_dir = Path(__file__).resolve().parent
        pi_dir = controller_dir.parent
        repository_root = pi_dir.parent.parent
        camera_only = env_bool("CAMERA_ONLY")
        ai_only = env_bool("AI_ONLY")
        hardware_test = env_bool("HARDWARE_TEST")
        without_api = camera_only or hardware_test

        def configured_path(name: str, default: Path) -> Path:
            path = Path(os.getenv(name, str(default))).expanduser()
            return path if path.is_absolute() else repository_root / path

        config = cls(
            camera_only=camera_only,
            ai_only=ai_only,
            hardware_test=hardware_test,
            api_url=os.getenv("MANAGEMENT_API_URL", "").rstrip("/"),
            machine_id=0 if without_api else int(os.getenv("RVM_MACHINE_ID", "0")),
            api_key=os.getenv("RVM_API_KEY", "").strip(),
            pet_rule_id=0 if camera_only else int(os.getenv("PET_RULE_ID", "0")),
            can_rule_id=0 if camera_only else int(os.getenv("CAN_RULE_ID", "0")),
            model_path=configured_path("MODEL_PATH", pi_dir / "models" / "best_ncnn_model"),
            serial_port=os.getenv("ARDUINO_SERIAL_PORT", "auto").strip(),
            serial_baud=int(os.getenv("ARDUINO_SERIAL_BAUD", "115200")),
            arduino_protocol=os.getenv("ARDUINO_PROTOCOL", "bravoforest").strip().lower(),
            camera_backend=os.getenv("CAMERA_BACKEND", "picamera2").strip().lower(),
            camera_device=os.getenv("CAMERA_DEVICE", "").strip(),
            camera_index=int(os.getenv("CAMERA_INDEX", "0")),
            camera_width=int(os.getenv("CAMERA_WIDTH", "640")),
            camera_height=int(os.getenv("CAMERA_HEIGHT", "480")),
            confidence=float(os.getenv("AI_CONFIDENCE", "0.70")),
            image_size=int(os.getenv("AI_IMAGE_SIZE", "320")),
            inference_fps=float(os.getenv("AI_INFERENCE_FPS", "3")),
            stable_frames=int(os.getenv("AI_STABLE_FRAMES", "5")),
            clear_frames=int(os.getenv("AI_CLEAR_FRAMES", "8")),
            show_preview=env_bool("SHOW_AI_PREVIEW"),
            preview_mode=os.getenv("AI_PREVIEW_MODE", "none").strip().lower(),
            preview_port=int(os.getenv("AI_PREVIEW_PORT", "8765")),
            state_db=configured_path("CONTROLLER_STATE_DB", pi_dir / "controller-state.sqlite3"),
            # Hướng servo theo phía lắp đầu dò: đổi biến môi trường, không cần sửa code.
            servo_pet_direction=os.getenv("SERVO_PET_DIRECTION", "LEFT").strip().upper(),
            servo_can_direction=os.getenv("SERVO_CAN_DIRECTION", "RIGHT").strip().upper(),
            proximity_invert=env_bool("PROXIMITY_INVERT"),
            # Tổng thời gian (cộng dồn, không cần liên tục) siêu âm phải thấy vật trong lượt.
            ultrasonic_hold_seconds=float(os.getenv("ULTRASONIC_HOLD_SECONDS", "1.0")),
            ultrasonic_dropout_seconds=float(os.getenv("ULTRASONIC_DROPOUT_SECONDS", "0.3")),
            # Firmware đã lấy mẫu đa số và lọc 120 ms; Pi chỉ lọc thêm một khoảng ngắn.
            proximity_debounce_seconds=float(os.getenv("PROXIMITY_DEBOUNCE_SECONDS", "0.05")),
            # Tầm phát hiện của cảm biến siêu âm; gửi xuống Arduino mỗi lần board khởi động.
            ultrasonic_distance_cm=float(os.getenv("ULTRASONIC_DISTANCE_CM", "15")),
            # Kim loại chạm đầu dò một lần trong lượt (hoặc ngay trước lượt) là được ghi nhớ.
            proximity_memory_seconds=float(os.getenv("PROXIMITY_MEMORY_SECONDS", "5")),
            sensor_confirm_timeout_seconds=float(os.getenv("SENSOR_CONFIRM_TIMEOUT_SECONDS", "20")),
            servo_hold_ms=int(os.getenv("SERVO_HOLD_MS", "1200")),
            # Sau khi giữ, servo lùi góc này về phía giữa rồi bật ra lại để vật rơi hẳn; 0 = tắt.
            servo_flick_deg=int(os.getenv("SERVO_FLICK_DEG", "0")),
            # Chai bẩn/còn nắp/còn nhãn: chạy ngược thêm sau khi camera hết thấy vật, tối đa REJECT_TIMEOUT.
            reject_run_on_seconds=float(os.getenv("REJECT_RUN_ON_SECONDS", "2.0")),
            reject_timeout_seconds=float(os.getenv("REJECT_TIMEOUT_SECONDS", "10")),
        )
        config.validate()
        return config

    def validate(self) -> None:
        errors: list[str] = []
        if self.camera_only and self.ai_only:
            errors.append("CAMERA_ONLY và AI_ONLY không thể bật cùng lúc")
        if self.hardware_test and (self.camera_only or self.ai_only):
            errors.append("HARDWARE_TEST không dùng cùng CAMERA_ONLY hoặc AI_ONLY")
        if self.hardware_test and self.arduino_protocol != "legacy":
            errors.append("HARDWARE_TEST chỉ hỗ trợ ARDUINO_PROTOCOL=legacy")
        if not self.camera_only and not self.hardware_test:
            if not self.api_url.startswith(("http://", "https://")):
                errors.append("MANAGEMENT_API_URL phải bắt đầu bằng http:// hoặc https://")
            if self.machine_id < 1:
                errors.append("RVM_MACHINE_ID phải là số nguyên lớn hơn 0")
            if not self.api_key:
                errors.append("RVM_API_KEY chưa được cấu hình")
            if self.pet_rule_id < 0 or self.can_rule_id < 0:
                errors.append("PET_RULE_ID và CAN_RULE_ID không được là số âm")
            elif self.pet_rule_id == 0 and self.can_rule_id == 0:
                errors.append("Cần cấu hình ít nhất một rule bao bì đang hoạt động")
            elif self.pet_rule_id > 0 and self.pet_rule_id == self.can_rule_id:
                errors.append("PET_RULE_ID và CAN_RULE_ID phải là hai quy tắc khác nhau trong cơ sở dữ liệu")
        if not self.model_path.exists():
            errors.append(f"Không tìm thấy model: {self.model_path}")
        elif self.model_path.is_dir() and not all(
            (self.model_path / name).is_file()
            for name in ("model.ncnn.param", "model.ncnn.bin", "metadata.yaml")
        ):
            errors.append(f"Thư mục NCNN không đầy đủ: {self.model_path}")
        if self.camera_backend not in {"opencv", "picamera2"}:
            errors.append("CAMERA_BACKEND chỉ nhận opencv hoặc picamera2")
        if self.arduino_protocol not in {"bravoforest", "legacy"}:
            errors.append("ARDUINO_PROTOCOL chỉ nhận bravoforest hoặc legacy")
        if not 0.0 < self.confidence <= 1.0:
            errors.append("AI_CONFIDENCE phải nằm trong khoảng (0, 1]")
        if not 0.5 <= self.inference_fps <= 10.0:
            errors.append("AI_INFERENCE_FPS phải nằm trong khoảng 0.5-10")
        if self.stable_frames < 1 or self.clear_frames < 1:
            errors.append("AI_STABLE_FRAMES và AI_CLEAR_FRAMES phải lớn hơn 0")
        if self.preview_mode not in {"none", "opencv", "web"}:
            errors.append("AI_PREVIEW_MODE chỉ nhận none, opencv hoặc web")
        if not 1 <= self.preview_port <= 65535:
            errors.append("AI_PREVIEW_PORT phải nằm trong khoảng 1-65535")
        if {self.servo_pet_direction, self.servo_can_direction} - SERVO_DIRECTIONS:
            errors.append("SERVO_PET_DIRECTION và SERVO_CAN_DIRECTION chỉ nhận LEFT hoặc RIGHT")
        elif self.servo_pet_direction == self.servo_can_direction:
            errors.append("SERVO_PET_DIRECTION và SERVO_CAN_DIRECTION phải là hai phía khác nhau")
        if not 0.1 <= self.ultrasonic_hold_seconds <= 5.0:
            errors.append("ULTRASONIC_HOLD_SECONDS phải nằm trong khoảng 0.1-5")
        if not 0.0 <= self.ultrasonic_dropout_seconds <= 3.0:
            errors.append("ULTRASONIC_DROPOUT_SECONDS phải nằm trong khoảng 0-3")
        if not 0.0 <= self.proximity_memory_seconds <= 30.0:
            errors.append("PROXIMITY_MEMORY_SECONDS phải nằm trong khoảng 0-30")
        if not 5.0 <= self.sensor_confirm_timeout_seconds <= 120.0:
            errors.append("SENSOR_CONFIRM_TIMEOUT_SECONDS phải nằm trong khoảng 5-120")
        if not 200 <= self.servo_hold_ms <= 5000:
            errors.append("SERVO_HOLD_MS phải nằm trong khoảng 200-5000")
        if not 0 <= self.servo_flick_deg <= 90:
            errors.append("SERVO_FLICK_DEG phải nằm trong khoảng 0-90")
        if not 0.0 <= self.reject_run_on_seconds <= 10.0:
            errors.append("REJECT_RUN_ON_SECONDS phải nằm trong khoảng 0-10")
        if not 2.0 <= self.reject_timeout_seconds <= 60.0:
            errors.append("REJECT_TIMEOUT_SECONDS phải nằm trong khoảng 2-60")
        if not 0.0 <= self.proximity_debounce_seconds <= 1.0:
            errors.append("PROXIMITY_DEBOUNCE_SECONDS phải nằm trong khoảng 0-1")
        if not 3.0 <= self.ultrasonic_distance_cm <= 60.0:
            errors.append("ULTRASONIC_DISTANCE_CM phải nằm trong khoảng 3-60")
        if errors:
            raise ValueError("; ".join(errors))


class WebPreview:
    def __init__(self, port: int, state_provider: Callable[[], dict[str, Any]] | None = None) -> None:
        self.condition = threading.Condition()
        self.jpeg: bytes | None = None
        self.updated_at = 0.0
        self.state_provider = state_provider
        preview = self

        class PreviewHandler(BaseHTTPRequestHandler):
            def do_GET(self) -> None:
                request_path = urlsplit(self.path).path
                if request_path == "/health":
                    with preview.condition:
                        frame_age_ms = int((time.monotonic() - preview.updated_at) * 1000) if preview.jpeg else None
                    ready = frame_age_ms is not None and frame_age_ms < 10_000
                    response_body = {
                        "status": "ready" if ready else "starting",
                        "frameAgeMs": frame_age_ms,
                    }
                    if preview.state_provider:
                        response_body.update(preview.state_provider())
                    payload = json.dumps(response_body).encode("utf-8")
                    self.send_response(HTTPStatus.OK if ready else HTTPStatus.SERVICE_UNAVAILABLE)
                    self.send_header("Content-Type", "application/json; charset=utf-8")
                    self.send_header("Content-Length", str(len(payload)))
                    self.send_header("Cache-Control", "no-store")
                    self.send_header("Access-Control-Allow-Origin", "*")
                    self.end_headers()
                    self.wfile.write(payload)
                    return
                if request_path == "/":
                    page = (
                        "<!doctype html><html><head><meta charset='utf-8'>"
                        "<title>BravoForest AI</title><style>"
                        "html,body{margin:0;width:100%;height:100%;background:#050b08;overflow:hidden}"
                        "img{width:100%;height:100%;object-fit:contain}</style></head>"
                        "<body><img src='/stream.mjpg' alt='BravoForest AI'></body></html>"
                    ).encode("utf-8")
                    self.send_response(HTTPStatus.OK)
                    self.send_header("Content-Type", "text/html; charset=utf-8")
                    self.send_header("Content-Length", str(len(page)))
                    self.send_header("Cache-Control", "no-store")
                    self.end_headers()
                    self.wfile.write(page)
                    return
                if request_path != "/stream.mjpg":
                    self.send_error(HTTPStatus.NOT_FOUND)
                    return
                self.send_response(HTTPStatus.OK)
                self.send_header("Content-Type", "multipart/x-mixed-replace; boundary=frame")
                self.send_header("Cache-Control", "no-store")
                self.send_header("Access-Control-Allow-Origin", "*")
                self.send_header("Cross-Origin-Resource-Policy", "cross-origin")
                self.end_headers()
                try:
                    while True:
                        with preview.condition:
                            preview.condition.wait(timeout=1.0)
                            jpeg = preview.jpeg
                        if jpeg is None:
                            continue
                        self.wfile.write(b"--frame\r\nContent-Type: image/jpeg\r\n")
                        self.wfile.write(f"Content-Length: {len(jpeg)}\r\n\r\n".encode("ascii"))
                        self.wfile.write(jpeg)
                        self.wfile.write(b"\r\n")
                except (BrokenPipeError, ConnectionResetError):
                    return

            def log_message(self, format: str, *args: Any) -> None:
                LOG.debug("Preview HTTP: " + format, *args)

        self.server = ThreadingHTTPServer(("127.0.0.1", port), PreviewHandler)
        self.thread = threading.Thread(target=self.server.serve_forever, name="web-preview", daemon=True)
        self.thread.start()
        LOG.info("Web preview: http://127.0.0.1:%d", port)

    def update(self, frame: Any) -> None:
        height, width = frame.shape[:2]
        if width > 640:
            frame = cv2.resize(
                frame,
                (640, max(1, round(height * 640 / width))),
                interpolation=cv2.INTER_AREA,
            )
        ok, encoded = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, 78])
        if not ok:
            return
        with self.condition:
            self.jpeg = encoded.tobytes()
            self.updated_at = time.monotonic()
            self.condition.notify_all()

    def close(self) -> None:
        self.server.shutdown()
        self.server.server_close()


class MachineApi:
    def __init__(self, config: Config) -> None:
        self.base_url = config.api_url
        self.machine_id = config.machine_id
        self.api_key = config.api_key
        self.session = requests.Session()

    def _headers(self) -> dict[str, str]:
        return {
            "x-machine-id": str(self.machine_id),
            "x-api-key": self.api_key,
            "x-request-nonce": uuid.uuid4().hex,
            "x-request-timestamp": str(int(time.time() * 1000)),
        }

    def active_session(self) -> dict[str, Any]:
        response = self.session.get(
            f"{self.base_url}/machine/sessions/active",
            headers=self._headers(),
            timeout=4,
        )
        response.raise_for_status()
        payload = response.json()
        session_id = payload.get("sessionId")
        return {
            "sessionId": str(session_id) if session_id is not None else None,
            "status": str(payload.get("status", "IDLE")),
            "finishRequested": bool(payload.get("finishRequested", False)),
        }

    def scan_options(self) -> dict[str, Any]:
        response = self.session.get(
            f"{self.base_url}/machine/scan-options",
            headers=self._headers(),
            timeout=5,
        )
        response.raise_for_status()
        return response.json()

    def record_item(self, event: dict[str, Any]) -> None:
        headers = self._headers()
        headers["x-idempotency-key"] = str(event["idempotencyKey"])
        payload = {"sensorData": event["sensorData"]}
        if event.get("ruleId") is not None:
            payload["ruleId"] = event["ruleId"]
        if event.get("rejectReasonId") is not None:
            payload["rejectReasonId"] = event["rejectReasonId"]
        response = self.session.post(
            f"{self.base_url}/machine/sessions/{event['sessionId']}/items",
            headers=headers,
            json=payload,
            timeout=5,
        )
        response.raise_for_status()

    def confirm_session(self, session_id: str) -> None:
        response = self.session.post(
            f"{self.base_url}/machine/sessions/{session_id}/confirm",
            headers=self._headers(),
            json={},
            timeout=5,
        )
        response.raise_for_status()

    def finalize_session(self, session_id: str) -> dict[str, Any]:
        response = self.session.post(
            f"{self.base_url}/machine/sessions/{session_id}/finalize",
            headers=self._headers(),
            json={},
            timeout=5,
        )
        response.raise_for_status()
        return response.json()


class PendingEventStore:
    """Persists accepted and rejected objects until the API acknowledges them."""

    def __init__(self, path: Path) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        self.connection = sqlite3.connect(path)
        self.connection.execute("BEGIN IMMEDIATE")
        self._create_table()
        columns = {row[1] for row in self.connection.execute("PRAGMA table_info(pending_item_events)")}
        if "reject_reason_id" not in columns:
            self.connection.execute("ALTER TABLE pending_item_events RENAME TO pending_item_events_legacy")
            self._create_table()
            self.connection.execute(
                """INSERT INTO pending_item_events
                   (idempotency_key,session_id,rule_id,reject_reason_id,sensor_data,created_at)
                   SELECT idempotency_key,session_id,rule_id,NULL,sensor_data,created_at
                   FROM pending_item_events_legacy"""
            )
            self.connection.execute("DROP TABLE pending_item_events_legacy")
        self.connection.commit()

    def _create_table(self) -> None:
        self.connection.execute(
            """
            CREATE TABLE IF NOT EXISTS pending_item_events (
                idempotency_key TEXT PRIMARY KEY,
                session_id TEXT NOT NULL,
                rule_id INTEGER,
                reject_reason_id INTEGER,
                sensor_data TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                CHECK ((rule_id IS NULL) != (reject_reason_id IS NULL))
            )
            """
        )

    def add(
        self,
        session_id: str,
        rule_id: int | None,
        sensor_data: dict[str, Any],
        reject_reason_id: int | None = None,
    ) -> str:
        if (rule_id is None) == (reject_reason_id is None):
            raise ValueError("Mỗi sự kiện phải có đúng một rule_id hoặc reject_reason_id")
        key = uuid.uuid4().hex
        self.connection.execute(
            "INSERT INTO pending_item_events VALUES (?, ?, ?, ?, ?, ?)",
            (key, session_id, rule_id, reject_reason_id, json.dumps(sensor_data), int(time.time())),
        )
        self.connection.commit()
        return key

    def pending(self) -> list[dict[str, Any]]:
        rows = self.connection.execute(
            "SELECT idempotency_key,session_id,rule_id,reject_reason_id,sensor_data FROM pending_item_events ORDER BY created_at"
        ).fetchall()
        pending_events = []
        for key, session_id, rule_id, reject_reason_id, sensor_data in rows:
            event = {"idempotencyKey": key, "sessionId": session_id, "sensorData": json.loads(sensor_data)}
            if rule_id is not None:
                event["ruleId"] = rule_id
            if reject_reason_id is not None:
                event["rejectReasonId"] = reject_reason_id
            pending_events.append(event)
        return pending_events

    def remove(self, key: str) -> None:
        self.connection.execute("DELETE FROM pending_item_events WHERE idempotency_key=?", (key,))
        self.connection.commit()

    def has_pending(self, session_id: str) -> bool:
        row = self.connection.execute(
            "SELECT 1 FROM pending_item_events WHERE session_id=? LIMIT 1",
            (session_id,),
        ).fetchone()
        return row is not None


class DryRunEventStore:
    """HARDWARE_TEST: chạy đủ chu trình phần cứng nhưng không lưu hay gửi giao dịch nào."""

    def add(
        self,
        session_id: str,
        rule_id: int | None,
        sensor_data: dict[str, Any],
        reject_reason_id: int | None = None,
    ) -> str:
        LOG.info(
            "[HARDWARE_TEST] Không ghi cơ sở dữ liệu: %s %s",
            "hợp lệ" if rule_id is not None else "từ chối",
            json.dumps(sensor_data, ensure_ascii=False),
        )
        return f"test-{uuid.uuid4().hex}"

    def pending(self) -> list[dict[str, Any]]:
        return []

    def remove(self, key: str) -> None:
        return None

    def has_pending(self, session_id: str) -> bool:
        return False


class ArduinoLink:
    def __init__(
        self,
        port: str,
        baud: int,
        protocol: str,
        sort_directions: dict[str, str],
        ultrasonic_distance_cm: float,
        servo_hold_ms: int,
        servo_flick_deg: int,
    ) -> None:
        resolved_port = self._auto_port() if port.lower() == "auto" else port
        LOG.info("Mở Arduino tại %s (%d baud)", resolved_port, baud)
        self.serial = serial.Serial(resolved_port, baudrate=baud, timeout=0, write_timeout=1)
        self.protocol = protocol
        self.sort_directions = sort_directions
        self.ultrasonic_distance_cm = ultrasonic_distance_cm
        self.servo_hold_ms = servo_hold_ms
        self.servo_flick_deg = servo_flick_deg
        self.last_sort_command: str | None = None
        self.buffer = bytearray()
        time.sleep(2.0)  # Most Arduino boards reset when the serial port is opened.
        self.configure()

    def configure(self) -> None:
        # Firmware cũ trả UNKNOWN cho các lệnh này và giữ mặc định; không ảnh hưởng chu trình.
        if self.protocol == "legacy":
            self.send(f"SET:DISTANCE_CM:{self.ultrasonic_distance_cm:g}")
            self.send(f"SET:SERVO_HOLD_MS:{self.servo_hold_ms}")
            self.send(f"SET:SERVO_FLICK_DEG:{self.servo_flick_deg}")

    @staticmethod
    def _auto_port() -> str:
        ports = list(list_ports.comports())
        preferred = [
            item for item in ports
            if any(token in f"{item.description} {item.manufacturer or ''}".lower()
                   for token in ("arduino", "ch340", "usb serial", "cp210"))
        ]
        candidates = preferred or ports
        if not candidates:
            raise RuntimeError("Không tìm thấy Arduino. Kiểm tra cáp USB và quyền truy cập cổng serial.")
        if len(candidates) > 1:
            LOG.warning("Có nhiều cổng serial; tự chọn %s", candidates[0].device)
        return candidates[0].device

    def send(self, command: str) -> None:
        LOG.info("PI -> ARDUINO: %s", command)
        self.serial.write(f"{command}\n".encode("ascii"))
        self.serial.flush()

    def stop(self) -> None:
        self.send("MOTOR:STOP" if self.protocol == "legacy" else "STOP")

    def accept(self, object_type: str) -> None:
        if self.protocol == "legacy":
            self.send("MOTOR:FORWARD")
            return
        self.send(f"ACCEPT {object_type}")

    def sort_legacy(self, object_type: str) -> str:
        if self.protocol != "legacy":
            raise RuntimeError("Lệnh phân loại cảm biến chỉ dùng với Arduino legacy")
        # Servo quay về phía đầu dò tương ứng: PET về phía siêu âm, CAN về phía
        # cảm biến kim loại. Phía lắp đặt lấy từ SERVO_PET_DIRECTION/SERVO_CAN_DIRECTION.
        direction = self.sort_directions[object_type]
        self.last_sort_command = f"SERVO:{direction}"
        self.send(self.last_sort_command)
        return direction

    def reject(self) -> None:
        self.send("MOTOR:REVERSE" if self.protocol == "legacy" else "REJECT")

    def clear(self) -> None:
        self.send("MOTOR:STOP" if self.protocol == "legacy" else "CLEAR")

    def read_lines(self) -> list[str]:
        waiting = self.serial.in_waiting
        if waiting:
            self.buffer.extend(self.serial.read(waiting))
        lines: list[str] = []
        while b"\n" in self.buffer:
            raw, _, remainder = self.buffer.partition(b"\n")
            self.buffer = bytearray(remainder)
            line = raw.decode("utf-8", errors="replace").strip()
            if line:
                lines.append(line)
        return lines

    def close(self) -> None:
        if self.serial.is_open:
            try:
                self.stop()
            finally:
                self.serial.close()


class Camera:
    def __init__(self, config: Config) -> None:
        self.backend = config.camera_backend
        self.capture: Any
        if self.backend == "picamera2":
            try:
                from picamera2 import Picamera2
            except ImportError as error:
                raise RuntimeError(
                    "Thiếu Picamera2. Cài bằng: sudo apt install python3-picamera2"
                ) from error
            camera = Picamera2(camera_num=config.camera_index)
            camera.configure(camera.create_video_configuration(
                main={"format": "RGB888", "size": (config.camera_width, config.camera_height)},
                controls={"FrameRate": 30.0},
                buffer_count=2,
            ))
            camera.start()
            self.capture = camera
        else:
            source: str | int = config.camera_device or config.camera_index
            capture = cv2.VideoCapture(source, cv2.CAP_V4L2)
            capture.set(cv2.CAP_PROP_FOURCC, cv2.VideoWriter_fourcc(*"MJPG"))
            capture.set(cv2.CAP_PROP_FRAME_WIDTH, config.camera_width)
            capture.set(cv2.CAP_PROP_FRAME_HEIGHT, config.camera_height)
            capture.set(cv2.CAP_PROP_FPS, 30)
            capture.set(cv2.CAP_PROP_BUFFERSIZE, 1)
            if not capture.isOpened():
                raise RuntimeError(f"Không mở được camera {source}")
            self.capture = capture

    def read(self) -> Any:
        if self.backend == "picamera2":
            # Picamera2's RGB888 capture_array is already BGR ordered for OpenCV.
            return self.capture.capture_array()
        ok, frame = self.capture.read()
        if not ok:
            raise RuntimeError("Camera không trả về frame")
        return frame

    def close(self) -> None:
        if self.backend == "picamera2":
            self.capture.stop()
        else:
            self.capture.release()


class LatestFrameReader:
    """Continuously capture and retain only the newest camera frame."""

    def __init__(self, camera: Camera) -> None:
        self.camera = camera
        self.condition = threading.Condition()
        self.stopped = threading.Event()
        self.frame: Any | None = None
        self.sequence = 0
        self.error: Exception | None = None
        self.thread = threading.Thread(target=self._capture, name="latest-camera-frame", daemon=True)
        self.thread.start()

    def _capture(self) -> None:
        try:
            while not self.stopped.is_set():
                frame = self.camera.read()
                with self.condition:
                    self.frame = frame
                    self.sequence += 1
                    self.condition.notify_all()
        except Exception as error:
            with self.condition:
                self.error = error
                self.condition.notify_all()

    def latest(self, after_sequence: int, timeout: float = 1.0) -> tuple[Any | None, int]:
        with self.condition:
            self.condition.wait_for(
                lambda: self.error is not None or (self.frame is not None and self.sequence != after_sequence),
                timeout=timeout,
            )
            if self.error is not None:
                raise RuntimeError(f"Camera dừng đọc frame: {self.error}") from self.error
            if self.frame is None or self.sequence == after_sequence:
                return None, after_sequence
            return self.frame.copy(), self.sequence

    def snapshot(self) -> Any | None:
        with self.condition:
            return None if self.frame is None else self.frame.copy()

    def close(self) -> None:
        self.stopped.set()
        self.thread.join(timeout=2.0)
        self.camera.close()


@dataclass
class Detection:
    label: str
    confidence: float
    boxes: tuple[tuple[int, int, int, int, str, float], ...] = ()


def cap_attached(bottle: tuple[int, int, int, int], cap: tuple[int, int, int, int]) -> bool:
    """Nắp nằm sát thân chai: theo quy ước nhãn, box chai không bao nắp nên nắp nằm ở đầu chai."""
    x1, y1, x2, y2 = bottle
    margin = 0.25 * max(x2 - x1, y2 - y1)
    cx1, cy1, cx2, cy2 = cap
    return cx1 <= x2 + margin and cx2 >= x1 - margin and cy1 <= y2 + margin and cy2 >= y1 - margin


def pick_detection(boxes: list[tuple[int, int, int, int, str, float]]) -> Detection | None:
    # Ưu tiên vật chứa đầy đủ (chai/lon) hơn nắp rời, rồi chọn kết quả tin cậy nhất.
    containers = [box for box in boxes if box[4] in CONTAINER_LABELS]
    ranked = containers or boxes
    if not ranked:
        return None
    x1, y1, x2, y2, label, confidence = max(ranked, key=lambda box: box[5])
    if label == "clean_pet" and any(
        box[4] == "bottle_cap" and cap_attached((x1, y1, x2, y2), box[:4]) for box in boxes
    ):
        # Chai sạch nhưng còn vặn nắp: không đạt chuẩn, phải trả ra như chai bẩn.
        label = CAPPED_PET_LABEL
    return Detection(label, confidence, tuple(boxes))


class VisionController:
    def __init__(self, config: Config) -> None:
        self.config = config
        self.api = None if config.camera_only or config.hardware_test else MachineApi(config)
        self.events: PendingEventStore | DryRunEventStore | None = (
            None if config.camera_only
            else DryRunEventStore() if config.hardware_test
            else PendingEventStore(config.state_db)
        )
        self.model = YOLO(str(config.model_path), task="detect")
        raw_names = self.model.names.values() if isinstance(self.model.names, dict) else self.model.names
        model_labels = {str(name).strip().lower() for name in raw_names}
        missing = set(VALID_LABELS) - model_labels
        if missing:
            raise RuntimeError(f"Model thiếu class bắt buộc: {', '.join(sorted(missing))}")
        LOG.info("Model labels: %s", ", ".join(sorted(model_labels)))

        self.reject_reason_ids: dict[str, int] = {}
        if config.hardware_test:
            # Giá trị giữ chỗ cho DryRunEventStore; không bao giờ được gửi tới API.
            self.reject_reason_ids = {"SENSOR_REJECTED": 0, "UNSUPPORTED_MATERIAL": 0}
            LOG.warning("Đang chạy HARDWARE_TEST: chạy camera, motor, cảm biến và servo nhưng KHÔNG ghi điểm")
        if self.api:
            try:
                options = self.api.scan_options()
                configured_rules = {
                    rule_id for rule_id in (config.pet_rule_id, config.can_rule_id)
                    if rule_id > 0
                }
                available = {
                    int(item["rule_id"]): item
                    for item in options.get("items", [])
                    if item.get("rule_id") is not None
                }
                self.reject_reason_ids = {
                    str(reason["code"]): int(reason["reject_reason_id"])
                    for reason in options.get("rejectReasons", [])
                    if reason.get("code") and reason.get("reject_reason_id") is not None
                }
            except (requests.RequestException, KeyError, TypeError, ValueError) as error:
                raise RuntimeError(f"Không xác minh được quy tắc bao bì từ cơ sở dữ liệu: {error}") from error
            missing_rules = configured_rules - available.keys()
            if missing_rules:
                raise RuntimeError(
                    "PET_RULE_ID/CAN_RULE_ID không còn là quy tắc đang hoạt động của máy trong cơ sở dữ liệu: "
                    + ", ".join(str(rule_id) for rule_id in sorted(missing_rules))
                )
            expected_material_codes = {"PET": "PET", "CAN": "ALU"}
            for material, rule_id in (("PET", config.pet_rule_id), ("CAN", config.can_rule_id)):
                if rule_id <= 0:
                    continue
                database_code = str(available[rule_id].get("material_code", "")).strip().upper()
                if database_code != expected_material_codes[material]:
                    raise RuntimeError(
                        f"Rule {rule_id} không khớp vật liệu AI {material}: "
                        f"database trả về {database_code or 'không rõ'}"
                    )
            missing_reasons = {"SENSOR_REJECTED", "UNSUPPORTED_MATERIAL"} - self.reject_reason_ids.keys()
            if missing_reasons:
                raise RuntimeError(
                    "Cơ sở dữ liệu thiếu lý do từ chối: " + ", ".join(sorted(missing_reasons))
                    + "; hãy chạy migration và seed_reference_data.sql"
                )
            for material, rule_id in (("PET", config.pet_rule_id), ("CAN", config.can_rule_id)):
                if rule_id > 0:
                    LOG.info(
                        "Đã xác minh rule %s=%s (%s) từ cơ sở dữ liệu",
                        material, rule_id, available[rule_id].get("container_name", ""),
                    )
                else:
                    LOG.info("Không có rule %s đang hoạt động; controller sẽ từ chối vật liệu này", material)

        self.arduino = (
            None if config.camera_only or config.ai_only
            else ArduinoLink(
                config.serial_port,
                config.serial_baud,
                config.arduino_protocol,
                {"PET": config.servo_pet_direction, "CAN": config.servo_can_direction},
                config.ultrasonic_distance_cm,
                config.servo_hold_ms,
                config.servo_flick_deg,
            )
        )
        LOG.info(
            "Hướng servo: PET -> %s, CAN -> %s; đảo tín hiệu kim loại: %s",
            config.servo_pet_direction, config.servo_can_direction, config.proximity_invert,
        )
        try:
            self.camera = Camera(config)
        except Exception:
            if self.arduino:
                self.arduino.close()
            raise
        self.mode = "CAMERA_ONLY" if config.camera_only else "IDLE"
        self.pending_object: dict[str, Any] | None = None
        self.candidate_label: str | None = None
        self.candidate_frames = 0
        self.candidate_cap_seen = False
        self.reject_clear_at: float | None = None
        self.clear_frames = 0
        self.hardware_action_until = 0.0
        self.legacy_cycle_started_at = 0.0
        self.ultrasonic_has_object = False
        self.ultrasonic_raw_state = False
        self.ultrasonic_raw_since = time.monotonic()
        self.ultrasonic_last_present_at: float | None = None
        # Thời gian siêu âm thấy vật, cộng dồn trong lượt FEEDING hiện tại.
        self.ultrasonic_accumulated = 0.0
        # Chỉ đếm khi siêu âm đã trống ít nhất một lần trong lượt (có vật MỚI đi vào), để
        # khung máy, cánh gạt hay vật cũ nằm trước cảm biến không xác nhận nhầm nhiều lượt.
        self.ultrasonic_armed = True
        self.ultrasonic_busy_since: float | None = None
        self.ultrasonic_stuck_warned = False
        self.sensor_tick_at = time.monotonic()
        self.proximity_has_can = False
        self.proximity_activated_at: float | None = None
        self.proximity_last_active_at: float | None = None
        self.proximity_raw_state = False
        self.proximity_raw_since = time.monotonic()
        self.proximity_stuck_warned = False
        # Kim loại của lượt trước không được tính cho lượt sau.
        self.last_cycle_finished_at = 0.0
        self.legacy_motor_stopped = True
        self.last_sort_direction: str | None = None
        self.last_sort_at = 0.0
        self.active_session_id: str | None = None
        self.active_session_status = "IDLE"
        self.finish_requested = False
        self.last_session_poll = 0.0
        self.last_queue_flush = 0.0
        self.live_activity: dict[str, Any] | None = None
        self.live_activity_until = 0.0

    def preview_state(self) -> dict[str, Any]:
        if self.live_activity and self.live_activity_until and time.monotonic() >= self.live_activity_until:
            self.live_activity = None
            self.live_activity_until = 0.0
        return {"activity": self.live_activity, "sensors": self.sensor_state()}

    def sensor_state(self) -> dict[str, Any]:
        recent_sort = self.last_sort_direction if time.monotonic() - self.last_sort_at <= 5.0 else None
        return {
            "arduino": self.arduino is not None,
            "hardwareTest": self.config.hardware_test,
            "mode": self.mode,
            "ultrasonic": self.ultrasonic_has_object,
            "proximity": self.proximity_has_can,
            "sortDirection": recent_sort,
            "petDirection": self.config.servo_pet_direction,
            "canDirection": self.config.servo_can_direction,
        }

    def rule_for(self, object_type: str | None) -> int:
        if object_type is None:
            return 0
        if self.config.hardware_test:
            # Chỉ đánh dấu loại được hỗ trợ; DryRunEventStore không gửi rule tới API.
            return 1
        return self.config.pet_rule_id if object_type == "PET" else self.config.can_rule_id

    def set_live_activity(
        self,
        status: str,
        *,
        label: str,
        confidence: float,
        message: str,
        event_key: str | None = None,
        expires_in: float = 0.0,
    ) -> None:
        if self.config.hardware_test and status == "SYNCING":
            # Không có API nên không có bước đồng bộ; hiển thị kết quả test rồi tự xóa.
            message = "Test phần cứng: cơ cấu đã phân loại xong, không ghi điểm."
            expires_in = 8.0
        self.live_activity = {
            "id": event_key or f"ai-{int(time.time() * 1000)}",
            "status": status,
            "aiClass": label,
            "confidence": round(float(confidence), 4),
            "message": message,
            "eventKey": event_key,
        }
        self.live_activity_until = time.monotonic() + expires_in if expires_in else 0.0

    def detect(self, frame: Any, *, render_preview: bool | None = None) -> tuple[Detection | None, Any]:
        result = self.model.predict(
            source=frame,
            conf=self.config.confidence,
            imgsz=self.config.image_size,
            verbose=False,
        )[0]
        if result.boxes is None:
            raise RuntimeError("best.pt không phải model object detection có bounding boxes")
        detected_boxes: list[tuple[int, int, int, int, str, float]] = []
        for box in result.boxes:
            confidence = float(box.conf[0])
            class_id = int(box.cls[0])
            label = str(result.names[class_id]).strip().lower()
            x1, y1, x2, y2 = (int(round(value)) for value in box.xyxy[0].tolist())
            detected_boxes.append((x1, y1, x2, y2, label, confidence))
        best = pick_detection(detected_boxes)
        needs_preview = (
            self.config.show_preview or self.config.preview_mode != "none"
            if render_preview is None else render_preview
        )
        annotated = result.plot() if needs_preview else frame
        return best, annotated

    def update_candidate(self, detection: Detection | None) -> bool:
        if detection is None:
            self.candidate_label = None
            self.candidate_frames = 0
            self.candidate_cap_seen = False
            return False
        # Chai sạch và chai còn nắp là cùng một vật; model có lúc bỏ sót nắp nên chỉ cần
        # một khung hình thấy nắp là cả lượt bị coi là chai còn nắp.
        label = "clean_pet" if detection.label == CAPPED_PET_LABEL else detection.label
        if label == self.candidate_label:
            self.candidate_frames += 1
        elif self.candidate_frames > 1:
            # One noisy inference must not flip an already stable object.
            self.candidate_frames -= 1
            return False
        else:
            self.candidate_label = label
            self.candidate_frames = 1
            self.candidate_cap_seen = False
        if detection.label == CAPPED_PET_LABEL:
            self.candidate_cap_seen = True
        stable = self.candidate_frames >= self.config.stable_frames
        if stable and label == "clean_pet" and self.candidate_cap_seen:
            detection.label = CAPPED_PET_LABEL
        return stable

    def _update_legacy_sensor_states(self) -> None:
        """Debounce noisy digital inputs before they can affect points."""
        now = time.monotonic()
        elapsed = now - self.sensor_tick_at
        self.sensor_tick_at = now
        # Firmware đã lọc nhiễu 150 ms. Mặt chai PET cong làm sóng siêu âm phản xạ
        # chập chờn, nên chỉ coi là hết vật khi mất tín hiệu lâu hơn khoảng dropout.
        if self.ultrasonic_raw_state:
            self.ultrasonic_last_present_at = now
        ultrasonic_present = self.ultrasonic_raw_state or bool(
            self.ultrasonic_last_present_at is not None
            and now - self.ultrasonic_last_present_at <= self.config.ultrasonic_dropout_seconds
        )
        if ultrasonic_present != self.ultrasonic_has_object:
            self.ultrasonic_has_object = ultrasonic_present
            LOG.info("Cảm biến siêu âm ổn định: %s", int(self.ultrasonic_has_object))
        if not self.ultrasonic_has_object:
            self.ultrasonic_armed = True
        # Cộng dồn thay vì đòi liên tục: vật lắc hay trượt qua lại vẫn đủ thời gian xác nhận.
        if self.mode == "FEEDING" and self.ultrasonic_armed and self.ultrasonic_has_object:
            self.ultrasonic_accumulated += elapsed

        if self.ultrasonic_has_object and self.mode == "IDLE":
            self.ultrasonic_busy_since = self.ultrasonic_busy_since or now
            if not self.ultrasonic_stuck_warned and now - self.ultrasonic_busy_since >= 30.0:
                self.ultrasonic_stuck_warned = True
                LOG.warning(
                    "Cảm biến siêu âm báo có vật liên tục 30 giây khi máy rảnh: có thể đang thấy khung máy "
                    "hoặc cánh gạt. Giảm ULTRASONIC_DISTANCE_CM hoặc chỉnh hướng cảm biến."
                )
        else:
            self.ultrasonic_busy_since = None
            self.ultrasonic_stuck_warned = False

        if self.proximity_raw_state != self.proximity_has_can and now - self.proximity_raw_since >= self.config.proximity_debounce_seconds:
            self.proximity_has_can = self.proximity_raw_state
            if self.proximity_has_can:
                self.proximity_activated_at = now
            else:
                self.proximity_stuck_warned = False
            LOG.info("Cảm biến kim loại ổn định: %s", int(self.proximity_has_can))
        if self.proximity_has_can:
            self.proximity_last_active_at = now

        if (
            self.proximity_has_can and not self.proximity_stuck_warned and self.mode == "IDLE"
            and self.proximity_activated_at is not None and now - self.proximity_activated_at >= 30.0
        ):
            self.proximity_stuck_warned = True
            LOG.warning(
                "Cảm biến kim loại báo có kim loại liên tục 30 giây. Nếu trước đầu dò không có kim loại, "
                "hãy đảo PROXIMITY_INVERT trong deploy/pi/.env"
            )

    def proximity_seen_for_cycle(self) -> bool:
        """Kim loại đã chạm đầu dò trong lượt này, hoặc trong PROXIMITY_MEMORY_SECONDS ngay trước lượt."""
        if self.proximity_last_active_at is None:
            return False
        window_start = max(
            self.legacy_cycle_started_at - self.config.proximity_memory_seconds,
            self.last_cycle_finished_at,
        )
        return self.proximity_last_active_at >= window_start

    def refresh_active_session(self) -> None:
        if self.config.hardware_test:
            # Phiên giả lập chỉ tồn tại trong RAM để chạy chu trình cơ khí; không có user, không có điểm.
            self.active_session_id = HARDWARE_TEST_SESSION_ID
            self.active_session_status = "DEPOSITING"
            self.finish_requested = False
            return
        if self.api is None:
            return
        now = time.monotonic()
        if now - self.last_session_poll < 1.0:
            return
        self.last_session_poll = now
        try:
            active = self.api.active_session()
            session_id = active["sessionId"]
            if session_id != self.active_session_id:
                LOG.info("Phiên DEPOSITING hiện tại: %s", session_id or "không có")
            self.active_session_id = session_id
            self.active_session_status = active["status"]
            self.finish_requested = active["finishRequested"]
        except requests.RequestException as error:
            self.active_session_id = None
            self.active_session_status = "IDLE"
            self.finish_requested = False
            LOG.warning("Không lấy được phiên hoạt động: %s", error)

    def finalize_if_ready(self) -> None:
        session_id = self.active_session_id
        if (
            self.api is None or self.events is None or session_id is None
            or not self.finish_requested or self.mode != "IDLE" or self.pending_object is not None
            or self.events.has_pending(session_id)
            or self.active_session_status not in {"DEPOSITING", "PROCESSING"}
        ):
            return

        try:
            if self.active_session_status == "DEPOSITING":
                self.api.confirm_session(session_id)
                self.active_session_status = "PROCESSING"
            result = self.api.finalize_session(session_id)
            self.active_session_status = "COMPLETED"
            LOG.info(
                "Đã hoàn tất phiên %s từ dữ liệu cơ sở dữ liệu: %s bao bì, %s điểm",
                session_id,
                result.get("acceptedItems", 0),
                result.get("points", 0),
            )
        except requests.RequestException as error:
            # Keep the persisted finish request. The next poll retries safely; finalization is idempotent.
            LOG.warning("Chưa hoàn tất được phiên %s, sẽ thử lại: %s", session_id, error)

    def flush_events(self) -> None:
        if self.api is None or self.events is None:
            return
        now = time.monotonic()
        if now - self.last_queue_flush < 1.0:
            return
        self.last_queue_flush = now
        for event in self.events.pending():
            try:
                self.api.record_item(event)
                self.events.remove(str(event["idempotencyKey"]))
                if (
                    self.live_activity
                    and self.live_activity.get("eventKey") == str(event["idempotencyKey"])
                    and self.live_activity.get("status") == "SYNCING"
                ):
                    self.live_activity = None
                    self.live_activity_until = 0.0
                LOG.info("Đã đồng bộ vật phẩm vào phiên %s", event["sessionId"])
            except requests.RequestException as error:
                status_code = getattr(getattr(error, "response", None), "status_code", None)
                if status_code is not None and 400 <= int(status_code) < 500 and int(status_code) not in {408, 429}:
                    LOG.error(
                        "Loại bỏ sự kiện lỗi vĩnh viễn HTTP %s (key=%s) để tránh nghẽn hàng đợi: %s",
                        status_code,
                        event["idempotencyKey"],
                        error,
                    )
                    self.events.remove(str(event["idempotencyKey"]))
                    continue
                LOG.warning("Chưa đồng bộ được vật phẩm, sẽ thử lại: %s", error)
                break

    def process_arduino(self) -> None:
        if self.arduino is None:
            return
        for line in self.arduino.read_lines():
            LOG.info("ARDUINO -> PI: %s", line)
            parts = line.split()
            if self.arduino.protocol == "legacy" and line.startswith("ULTRASONIC:"):
                raw_state = line.endswith(":1")
                if raw_state != self.ultrasonic_raw_state:
                    self.ultrasonic_raw_state = raw_state
                    self.ultrasonic_raw_since = time.monotonic()
                continue
            if self.arduino.protocol == "legacy" and line.startswith("PROXIMITY:"):
                raw_state = line.endswith(":1") != self.config.proximity_invert
                if raw_state != self.proximity_raw_state:
                    self.proximity_raw_state = raw_state
                    self.proximity_raw_since = time.monotonic()
                continue
            if (
                self.arduino.protocol == "legacy" and line.startswith("SERVO:DONE")
                and self.mode == "SORTING" and self.pending_object is not None
            ):
                # Servo đã quay tới phía phân loại và về giữa: chốt lượt ngay, không chờ hết giờ dự phòng.
                self.pending_object["servoDone"] = True
                self.hardware_action_until = time.monotonic()
                continue
            if line == "READY":
                # Board vừa khởi động lại thì cấu hình về mặc định; gửi lại tầm siêu âm.
                self.arduino.configure()
            if (
                line == "READY" and self.arduino.protocol == "legacy"
                and self.pending_object is not None and self.mode in {"FEEDING", "SORTING"}
            ):
                # Uno tự reset giữa chu trình (thường do motor kéo sụt nguồn 5V). Vật vẫn
                # còn trong máy nên gửi lại lệnh đang dở thay vì âm thầm bỏ chu trình.
                LOG.warning(
                    "Arduino khởi động lại khi đang %s; gửi lại lệnh. Hãy cấp nguồn riêng cho driver motor "
                    "và nối chung GND với Arduino.",
                    self.mode,
                )
                if self.mode == "FEEDING" and not self.legacy_motor_stopped:
                    self.arduino.accept(str(self.pending_object["objectType"]))
                elif self.mode == "SORTING" and self.arduino.last_sort_command:
                    self.arduino.send(self.arduino.last_sort_command)
                continue
            if line == "READY":
                self.mode = "IDLE"
                self.pending_object = None
                self.clear_frames = 0
                self.candidate_label = None
                self.candidate_frames = 0
            elif len(parts) == 3 and parts[0] == "RESULT" and self.pending_object:
                pending = self.pending_object
                reported_type = parts[1].upper()
                expected_type = str(pending.get("objectType", "")).upper()
                rule_id = int(pending.get("ruleId", 0))
                mechanism_accepted = parts[2] == "1" and rule_id > 0 and reported_type == expected_type
                if self.events is None:
                    raise RuntimeError("Kho lưu sự kiện chưa được khởi tạo")
                sensor_data = {
                    "source": "pi-yolo-ai-arduino",
                    "classificationSource": "CAMERA_AI_AND_ARDUINO",
                    "aiClass": pending["label"],
                    "aiConfidence": round(float(pending["confidence"]), 4),
                    "aiObjectType": expected_type,
                    "arduinoObjectType": reported_type,
                    "mechanismCompleted": True,
                    "classificationAccepted": mechanism_accepted,
                }
                if mechanism_accepted:
                    event_key = self.events.add(str(pending["sessionId"]), rule_id, sensor_data)
                    self.set_live_activity(
                        "SYNCING", label=str(pending["label"]), confidence=float(pending["confidence"]),
                        message="Đã phân loại xong, đang đồng bộ điểm.", event_key=event_key,
                    )
                    LOG.info("Arduino xác nhận hoàn tất %s; đã xếp hàng giao dịch hợp lệ", reported_type)
                else:
                    sensor_data["reason"] = "Arduino không xác nhận chu trình phân loại hợp lệ"
                    event_key = self.events.add(
                        str(pending["sessionId"]),
                        None,
                        sensor_data,
                        reject_reason_id=self.reject_reason_ids["SENSOR_REJECTED"],
                    )
                    self.set_live_activity(
                        "HARDWARE_ERROR", label=str(pending["label"]), confidence=float(pending["confidence"]),
                        message="AI đã nhận diện nhưng cơ cấu không xác nhận đúng loại vật thể.",
                        event_key=event_key, expires_in=12.0,
                    )
                    LOG.warning("Arduino không xác nhận vật phẩm %s; không cộng điểm", expected_type)
                self.mode = "WAIT_CLEAR"
                self.pending_object = None
            elif line.startswith("ERROR FEED_TIMEOUT") or line.startswith("ERROR REJECT_TIMEOUT"):
                if self.pending_object and self.events is not None:
                    event_key = self.events.add(
                        str(self.pending_object["sessionId"]),
                        None,
                        {
                            "source": "pi-yolo-ai-arduino",
                            "classificationSource": "CAMERA_AI_AND_ARDUINO",
                            "aiClass": self.pending_object["label"],
                            "aiConfidence": round(float(self.pending_object["confidence"]), 4),
                            "mechanismCompleted": False,
                            "classificationAccepted": False,
                            "reason": line,
                        },
                        reject_reason_id=self.reject_reason_ids["SENSOR_REJECTED"],
                    )
                    self.set_live_activity(
                        "HARDWARE_ERROR", label=str(self.pending_object["label"]),
                        confidence=float(self.pending_object["confidence"]),
                        message="AI đã nhận diện nhưng cơ cấu chưa hoàn tất.",
                        event_key=event_key, expires_in=12.0,
                    )
                self.mode = "WAIT_CLEAR"
                self.pending_object = None

        if self.arduino.protocol == "legacy":
            self._update_legacy_sensor_states()

        if (
            self.arduino.protocol == "legacy" and self.mode == "SORTING"
            and self.hardware_action_until > 0 and time.monotonic() >= self.hardware_action_until
        ):
            self.arduino.stop()
            self.legacy_motor_stopped = True
            if self.pending_object is not None and self.events is not None:
                pending = self.pending_object
                rule_id = int(pending.get("ruleId", 0))
                sensor_data = {
                    "source": "pi-arduino-sensors",
                    "classificationSource": "CAMERA_AI_AND_ARDUINO",
                    "aiClass": pending["label"],
                    "aiConfidence": round(float(pending["confidence"]), 4),
                    "ultrasonicConfirmed": True,
                    "ultrasonicSeconds": pending.get("ultrasonicSeconds"),
                    "servoDone": bool(pending.get("servoDone")),
                    "proximityDetectedCan": bool(pending.get("proximityDetectedCan")),
                    "aiObjectType": pending.get("objectType"),
                    "sensorObjectType": pending.get("sensorObjectType"),
                    "sensorConsistent": bool(pending.get("sensorConsistent")),
                    "sortDirection": pending.get("sortDirection"),
                    "mechanismCompleted": True,
                    "classificationAccepted": rule_id > 0 and bool(pending.get("classificationConfirmed")),
                }
                if rule_id > 0 and bool(pending.get("classificationConfirmed")):
                    event_key = self.events.add(str(pending["sessionId"]), rule_id, sensor_data)
                    self.set_live_activity(
                        "SYNCING", label=str(pending["label"]), confidence=float(pending["confidence"]),
                        message="Đã phân loại xong, đang đồng bộ điểm.", event_key=event_key,
                    )
                    LOG.info("Cơ cấu legacy hoàn tất %s; đã xếp hàng giao dịch", pending.get("objectType"))
                else:
                    sensor_data["reason"] = (
                        "AI nhận lon nhưng cảm biến kim loại không xác nhận"
                        if not pending.get("classificationConfirmed")
                        else f"Chưa có rule {pending.get('objectType')} đang hoạt động"
                    )
                    event_key = self.events.add(
                        str(pending["sessionId"]),
                        None,
                        sensor_data,
                        reject_reason_id=self.reject_reason_ids["SENSOR_REJECTED"],
                    )
                    self.set_live_activity(
                        "HARDWARE_ERROR", label=str(pending["label"]), confidence=float(pending["confidence"]),
                        message=str(sensor_data["reason"]), event_key=event_key, expires_in=12.0,
                    )
            self.mode = "IDLE" if self.finish_requested else "WAIT_CLEAR"
            self.pending_object = None
            self.hardware_action_until = 0.0

    def start_legacy_cycle(self, detection: Detection, object_type: str | None, rule_id: int) -> None:
        if self.arduino is None or self.events is None or self.active_session_id is None:
            return
        now = time.monotonic()
        self.clear_frames = 0
        self.legacy_cycle_started_at = now
        self.ultrasonic_accumulated = 0.0
        self.ultrasonic_armed = not self.ultrasonic_has_object
        self.candidate_label = None
        self.candidate_frames = 0

        if object_type and rule_id > 0:
            self.pending_object = {
                "label": detection.label,
                "confidence": detection.confidence,
                "sessionId": self.active_session_id,
                "objectType": object_type,
                "ruleId": rule_id,
            }
            self.arduino.accept(object_type)
            self.legacy_motor_stopped = False
            self.mode = "FEEDING"
            self.set_live_activity(
                "PROCESSING", label=detection.label, confidence=detection.confidence,
                message=f"AI đã xác nhận {object_type}; đang chờ cảm biến và cơ cấu.",
            )
            LOG.info("AI cho vật hợp lệ đi vào: %s (%.3f)", detection.label, detection.confidence)
            return

        reason = REJECT_REASONS.get(detection.label, f"AI từ chối vật thể: {detection.label}")
        event_key = self.events.add(
            self.active_session_id,
            None,
            {
                "source": "pi-yolo-ai",
                "classificationSource": "CAMERA_AI",
                "aiClass": detection.label,
                "aiConfidence": round(float(detection.confidence), 4),
                "classificationAccepted": False,
                "reason": reason,
            },
            reject_reason_id=self.reject_reason_ids["UNSUPPORTED_MATERIAL"],
        )
        self.set_live_activity(
            "REJECTED_AI", label=detection.label, confidence=detection.confidence,
            message=f"{reason}: không nhận, băng chuyền đang đưa vật ra ngoài.", event_key=event_key, expires_in=10.0,
        )
        self.pending_object = None
        self.arduino.reject()
        self.legacy_motor_stopped = False
        self.reject_clear_at = None
        self.mode = "REJECTING"
        LOG.info("AI trả ngược vật không hợp lệ: %s", detection.label)

    def finish_legacy_sensor_sort(self) -> None:
        if self.arduino is None or self.events is None or self.pending_object is None:
            return
        # The model selects the material/rule. Ultrasonic confirms that the
        # physical object reached the gate. Metal sensing confirms CAN, but can
        # never change an AI clean_pet result into the CAN rule.
        object_type = str(self.pending_object["objectType"])
        proximity_seen = self.proximity_seen_for_cycle()
        sensor_type = "CAN" if proximity_seen else "PET"
        rule_id = int(self.pending_object["ruleId"])
        sensor_consistent = object_type == sensor_type
        classification_confirmed = object_type == "PET" or proximity_seen
        self.last_cycle_finished_at = time.monotonic()
        self.pending_object["proximityDetectedCan"] = proximity_seen
        self.pending_object["ultrasonicSeconds"] = round(self.ultrasonic_accumulated, 2)
        self.pending_object["sensorObjectType"] = sensor_type
        self.pending_object["sensorConsistent"] = sensor_consistent
        self.pending_object["classificationConfirmed"] = classification_confirmed
        self.arduino.stop()
        self.legacy_motor_stopped = True
        direction: str | None = None
        if classification_confirmed:
            direction = self.arduino.sort_legacy(object_type)
            self.last_sort_direction = direction
            self.last_sort_at = time.monotonic()
        else:
            self.arduino.last_sort_command = None
            self.arduino.reject()
        self.pending_object["sortDirection"] = direction
        self.pending_object["servoDone"] = False
        self.ultrasonic_accumulated = 0.0
        self.mode = "SORTING"
        self.set_live_activity(
            "SORTING", label=str(self.pending_object["label"]),
            confidence=float(self.pending_object["confidence"]),
            message=(
                f"Đã nhận {object_type}; servo quay {direction} về phía "
                f"{'cảm biến kim loại' if object_type == 'CAN' else 'cảm biến siêu âm'}."
                if direction else "Cảm biến kim loại chưa xác nhận lon; đang trả vật ra."
            ),
        )
        # Servo: chờ firmware báo SERVO:DONE (đã quay về giữa); nếu firmware cũ không báo
        # thì hết thời gian giữ + quay về + dự phòng mới chốt. Trả vật (không quay servo) giữ 1,3 s.
        self.hardware_action_until = time.monotonic() + (
            self.config.servo_hold_ms / 1000 + (0.6 if self.config.servo_flick_deg else 0) + 0.4 + 2.0
            if direction else 1.3
        )
        LOG.info(
            "AI=%s, cảm biến=%s, đủ điều kiện=%s, servo=%s; chờ cơ cấu hoàn tất",
            object_type,
            sensor_type,
            classification_confirmed,
            direction or "không quay",
        )

    def handle_legacy_cycle(self, detection: Detection | None) -> None:
        if self.arduino is None:
            return
        now = time.monotonic()

        if self.mode == "FEEDING":
            camera_accepts_object = bool(detection and detection.label in VALID_LABELS)
            if not camera_accepts_object:
                self.clear_frames += 1
                if self.clear_frames >= self.config.clear_frames and not self.legacy_motor_stopped:
                    self.arduino.stop()
                    self.legacy_motor_stopped = True
            else:
                self.clear_frames = 0
                if self.legacy_motor_stopped:
                    self.arduino.accept(VALID_LABELS[detection.label])
                    self.legacy_motor_stopped = False

            ultrasonic_ok = self.ultrasonic_accumulated >= self.config.ultrasonic_hold_seconds
            object_type = str(self.pending_object["objectType"]) if self.pending_object else ""
            if object_type == "CAN":
                # Lon: motor chạy tới khi camera không còn thấy lon, rồi phải có CẢ siêu âm
                # và cảm biến kim loại phát hiện vật thì servo mới quay; chưa đủ thì tiếp tục chờ.
                motor_phase_done = self.legacy_motor_stopped and self.clear_frames >= self.config.clear_frames
                proximity_ok = self.proximity_seen_for_cycle()
                if motor_phase_done and ultrasonic_ok and proximity_ok:
                    self.finish_legacy_sensor_sort()
                    return
                if motor_phase_done and self.pending_object is not None and not self.pending_object.get("awaitingSensors"):
                    self.pending_object["awaitingSensors"] = True
                    self.set_live_activity(
                        "PROCESSING", label=str(self.pending_object["label"]),
                        confidence=float(self.pending_object["confidence"]),
                        message="Đang chờ cảm biến siêu âm và cảm biến kim loại cùng xác nhận lon.",
                    )
            elif ultrasonic_ok:
                self.finish_legacy_sensor_sort()
                return

            timeout = self.config.sensor_confirm_timeout_seconds
            if now - self.legacy_cycle_started_at >= timeout:
                self.arduino.stop()
                self.legacy_motor_stopped = True
                self.last_cycle_finished_at = now
                missing: list[str] = []
                if not ultrasonic_ok:
                    missing.append("cảm biến siêu âm")
                if object_type == "CAN" and not self.proximity_seen_for_cycle():
                    missing.append("cảm biến kim loại")
                if not missing:
                    # Đủ cảm biến nhưng camera vẫn thấy lon nên motor chưa xong giai đoạn đưa vào.
                    missing.append("camera (vật chưa ra khỏi khung hình)")
                missing_text = " và ".join(missing)
                if self.pending_object is not None and self.events is not None:
                    event_key = self.events.add(
                        str(self.pending_object["sessionId"]),
                        None,
                        {
                            "source": "pi-arduino-sensors",
                            "classificationSource": "CAMERA_AI_AND_ARDUINO",
                            "aiClass": self.pending_object["label"],
                            "aiConfidence": round(float(self.pending_object["confidence"]), 4),
                            "ultrasonicSeconds": round(self.ultrasonic_accumulated, 2),
                            "proximityDetectedCan": self.proximity_seen_for_cycle(),
                            "classificationAccepted": False,
                            "reason": f"{missing_text.capitalize()} chưa xác nhận vật thể trong {timeout:g} giây",
                        },
                        reject_reason_id=self.reject_reason_ids["SENSOR_REJECTED"],
                    )
                    self.set_live_activity(
                        "HARDWARE_ERROR", label=str(self.pending_object["label"]),
                        confidence=float(self.pending_object["confidence"]),
                        message=f"AI đã nhận diện nhưng {missing_text} chưa xác nhận vật thể.",
                        event_key=event_key, expires_in=12.0,
                    )
                self.pending_object = None
                self.mode = "IDLE" if self.finish_requested else "WAIT_CLEAR"
            return

        if self.mode == "REJECTING":
            if self.finish_requested:
                self.arduino.stop()
                self.legacy_motor_stopped = True
                self.mode = "IDLE"
                self.clear_frames = 0
                return
            self.clear_frames = self.clear_frames + 1 if detection is None else 0
            if self.clear_frames >= self.config.clear_frames:
                if self.reject_clear_at is None:
                    self.reject_clear_at = now
            else:
                self.reject_clear_at = None
            # Camera hết thấy vật chưa có nghĩa vật đã ra khỏi máy: chạy ngược thêm một
            # khoảng REJECT_RUN_ON_SECONDS để đẩy hẳn chai ra ngoài.
            ejected = self.reject_clear_at is not None and now - self.reject_clear_at >= self.config.reject_run_on_seconds
            expired = now - self.legacy_cycle_started_at >= self.config.reject_timeout_seconds
            if ejected or expired:
                self.arduino.stop()
                self.legacy_motor_stopped = True
                self.mode = "IDLE" if expired or self.finish_requested else "WAIT_CLEAR"
                self.clear_frames = 0
                self.reject_clear_at = None

    def handle_idle_detection(self, detection: Detection | None, stable: bool) -> None:
        if not detection or not stable:
            return

        object_type = VALID_LABELS.get(detection.label)
        rule_id = self.rule_for(object_type)
        has_active_rule = rule_id > 0
        if self.arduino is not None and self.arduino.protocol == "legacy":
            if (
                self.active_session_id and self.active_session_status == "DEPOSITING"
                and not self.finish_requested
            ):
                self.start_legacy_cycle(detection, object_type, rule_id)
            else:
                LOG.info("AI nhận diện %s nhưng chưa có phiên DEPOSITING; motor giữ dừng", detection.label)
                self.candidate_label = None
                self.candidate_frames = 0
            return
        if (
            object_type and has_active_rule and self.active_session_id
            and self.active_session_status == "DEPOSITING" and not self.finish_requested
        ):
            self.pending_object = {
                "label": detection.label,
                "objectType": object_type,
                "confidence": detection.confidence,
                "sessionId": self.active_session_id,
                "ruleId": rule_id,
            }
            if self.arduino is None:
                raise RuntimeError("Arduino chưa được khởi tạo")
            self.arduino.accept(object_type)
            self.mode = "ACCEPTING"
            if self.arduino.protocol == "legacy":
                self.hardware_action_until = time.monotonic() + 1.5
            LOG.info(
                "AI chấp nhận %s, confidence %.3f; chờ Arduino xác nhận hoàn tất trước khi ghi giao dịch",
                detection.label,
                detection.confidence,
            )
        else:
            if object_type is None:
                reason = REJECT_REASONS.get(detection.label, f"class không hợp lệ: {detection.label}")
            elif not has_active_rule:
                reason = f"chưa có rule {object_type} đang hoạt động trong database"
            else:
                reason = "không có phiên DEPOSITING"
            LOG.info("Trả vật thể ra (%s)", reason)
            if (
                (object_type is None or not has_active_rule) and self.active_session_id
                and self.active_session_status == "DEPOSITING" and not self.finish_requested
            ):
                if self.events is None:
                    raise RuntimeError("Kho lưu sự kiện chưa được khởi tạo")
                sensor_data = {
                    "source": "pi-yolo-ai",
                    "classificationSource": "CAMERA_AI",
                    "aiClass": detection.label,
                    "aiConfidence": round(float(detection.confidence), 4),
                    "classificationAccepted": False,
                    "reason": reason,
                }
                self.events.add(
                    self.active_session_id,
                    None,
                    sensor_data,
                    reject_reason_id=self.reject_reason_ids["UNSUPPORTED_MATERIAL"],
                )
            self.pending_object = None
            if self.arduino is None:
                raise RuntimeError("Arduino chưa được khởi tạo")
            self.arduino.reject()
            self.mode = "REJECTING"
            if self.arduino.protocol == "legacy":
                self.hardware_action_until = time.monotonic() + 1.2

        self.candidate_label = None
        self.candidate_frames = 0

    def handle_ai_only_detection(self, detection: Detection | None) -> None:
        if not detection:
            return

        object_type = VALID_LABELS.get(detection.label)
        rule_id = (
            self.config.pet_rule_id if object_type == "PET"
            else self.config.can_rule_id if object_type == "CAN"
            else 0
        )
        session_id = self.active_session_id
        if (
            not session_id or self.active_session_status != "DEPOSITING"
            or self.finish_requested or self.events is None
        ):
            LOG.info("AI nhận diện %s nhưng chưa có phiên gửi đang hoạt động; không ghi giao dịch", detection.label)
        elif object_type and rule_id > 0:
            key = self.events.add(session_id, rule_id, {
                "source": "pi-yolo-ai",
                "classificationSource": "CAMERA_AI",
                "aiClass": detection.label,
                "aiConfidence": round(float(detection.confidence), 4),
                "classificationAccepted": True,
            })
            LOG.info("AI_ONLY chấp nhận %s (%.3f), đã xếp hàng giao dịch %s", detection.label, detection.confidence, key)
        else:
            reason = REJECT_REASONS.get(detection.label, f"class không hợp lệ: {detection.label}") if object_type is None else f"chưa có rule {object_type} đang hoạt động trong database"
            key = self.events.add(session_id, None, {
                "source": "pi-yolo-ai",
                "classificationSource": "CAMERA_AI",
                "aiClass": detection.label,
                "aiConfidence": round(float(detection.confidence), 4),
                "classificationAccepted": False,
                "reason": reason,
            }, reject_reason_id=self.reject_reason_ids["UNSUPPORTED_MATERIAL"])
            LOG.info("AI_ONLY từ chối %s, đã ghi nhận hoạt động %s", detection.label, key)

        self.mode = "WAIT_CLEAR"
        self.candidate_label = None
        self.candidate_frames = 0

    def handle_clear_detection(self, detection: Detection | None) -> None:
        if self.finish_requested:
            if self.arduino is None:
                raise RuntimeError("Arduino chưa được khởi tạo")
            self.arduino.stop()
            self.mode = "IDLE"
            self.pending_object = None
            self.clear_frames = 0
            return
        if detection is None:
            self.clear_frames += 1
        else:
            self.clear_frames = 0
        if self.clear_frames >= self.config.clear_frames:
            if self.arduino is None:
                raise RuntimeError("Arduino chưa được khởi tạo")
            self.arduino.clear()
            self.mode = "IDLE" if self.arduino.protocol == "legacy" else "CLEARING"
            self.clear_frames = 0

    def run(self) -> None:
        if self.config.camera_only or self.config.ai_only:
            self.run_camera_only()
            return
        if self.arduino is None:
            raise RuntimeError("Arduino chưa được khởi tạo")
        self.arduino.stop()
        web_preview = WebPreview(self.config.preview_port, self.preview_state) if self.config.preview_mode == "web" else None
        frames = LatestFrameReader(self.camera)
        sequence = 0
        inference_interval = 1.0 / self.config.inference_fps
        next_inference_at = 0.0
        preview_stopped = threading.Event()
        preview_lock = threading.Lock()
        preview_detection: dict[str, Any] = {
            "boxes": (),
            "label": "none",
            "confidence": 0.0,
            "updated_at": 0.0,
        }

        def render_live_preview() -> None:
            if web_preview is None:
                return
            while not preview_stopped.wait(0.1):
                preview_frame = frames.snapshot()
                if preview_frame is None:
                    continue
                with preview_lock:
                    boxes = preview_detection["boxes"]
                    label = preview_detection["label"]
                    confidence = preview_detection["confidence"]
                    detection_age = time.monotonic() - preview_detection["updated_at"]
                if detection_age <= 2.5:
                    for x1, y1, x2, y2, box_label, box_confidence in boxes:
                        color = (65, 210, 105) if box_label in VALID_LABELS else (0, 190, 255)
                        cv2.rectangle(preview_frame, (x1, y1), (x2, y2), color, 2)
                        cv2.putText(
                            preview_frame,
                            f"{box_label.upper()} {box_confidence:.2f}",
                            (x1, max(22, y1 - 7)),
                            cv2.FONT_HERSHEY_SIMPLEX,
                            0.6,
                            color,
                            2,
                            cv2.LINE_AA,
                        )
                cv2.putText(
                    preview_frame,
                    f"{self.mode} | {label} {confidence:.2f}",
                    (14, 28),
                    cv2.FONT_HERSHEY_SIMPLEX,
                    0.7,
                    (0, 255, 0) if label in VALID_LABELS else (0, 190, 255),
                    2,
                    cv2.LINE_AA,
                )
                # Font OpenCV không có dấu tiếng Việt nên dòng trạng thái cảm biến dùng ASCII.
                sensors = self.sensor_state()
                sensor_text = (
                    f"SIEU AM: {'CO VAT' if sensors['ultrasonic'] else 'TRONG'} | "
                    f"KIM LOAI: {'CO' if sensors['proximity'] else 'KHONG'}"
                )
                if sensors["sortDirection"]:
                    sensor_text += f" | SERVO -> {sensors['sortDirection']}"
                frame_height = preview_frame.shape[0]
                cv2.putText(
                    preview_frame, sensor_text, (14, frame_height - 16),
                    cv2.FONT_HERSHEY_SIMPLEX, 0.6, (255, 255, 255), 2, cv2.LINE_AA,
                )
                if self.config.hardware_test:
                    cv2.putText(
                        preview_frame, "TEST PHAN CUNG - KHONG GHI DIEM", (14, 56),
                        cv2.FONT_HERSHEY_SIMPLEX, 0.6, (0, 190, 255), 2, cv2.LINE_AA,
                    )
                web_preview.update(preview_frame)

        preview_thread = threading.Thread(
            target=render_live_preview,
            name="camera-live-preview",
            daemon=True,
        )
        preview_thread.start()
        LOG.info(
            "Controller sẵn sàng: %.1f lần suy luận/giây, chỉ xử lý frame mới nhất.",
            self.config.inference_fps,
        )
        try:
            while True:
                self.process_arduino()
                self.refresh_active_session()
                self.flush_events()
                self.finalize_if_ready()

                session_accepts_items = bool(
                    self.active_session_id
                    and self.active_session_status == "DEPOSITING"
                    and not self.finish_requested
                )
                needs_detection = (
                    (session_accepts_items and self.mode == "IDLE")
                    or self.mode in {"FEEDING", "REJECTING", "WAIT_CLEAR"}
                )
                if not needs_detection:
                    if web_preview:
                        with preview_lock:
                            preview_detection["boxes"] = ()
                            preview_detection["label"] = "none"
                            preview_detection["confidence"] = 0.0
                            preview_detection["updated_at"] = time.monotonic()
                    time.sleep(0.05)
                    continue

                now = time.monotonic()
                if now < next_inference_at:
                    time.sleep(min(0.02, next_inference_at - now))
                    continue
                frame, sequence = frames.latest(sequence, timeout=0.25)
                if frame is None:
                    continue
                next_inference_at = time.monotonic() + inference_interval
                detection, annotated = self.detect(frame, render_preview=self.config.show_preview)
                if web_preview:
                    with preview_lock:
                        preview_detection["boxes"] = detection.boxes if detection else ()
                        preview_detection["label"] = detection.label if detection else "none"
                        preview_detection["confidence"] = detection.confidence if detection else 0.0
                        preview_detection["updated_at"] = time.monotonic()
                stable = self.update_candidate(detection) if self.mode == "IDLE" else False

                if self.mode == "IDLE":
                    self.handle_idle_detection(detection, stable)
                elif self.arduino.protocol == "legacy" and self.mode in {"FEEDING", "REJECTING"}:
                    self.handle_legacy_cycle(detection)
                elif self.mode == "WAIT_CLEAR":
                    self.handle_clear_detection(detection)

                if self.config.show_preview:
                    label = detection.label if detection else "none"
                    cv2.putText(annotated, f"{self.mode} | {label}", (20, 35),
                                cv2.FONT_HERSHEY_SIMPLEX, 0.9, (0, 255, 0), 2)
                    cv2.imshow("BravoForest AI", annotated)
                    if cv2.waitKey(1) & 0xFF == ord("q"):
                        break
        finally:
            preview_stopped.set()
            preview_thread.join(timeout=2.0)
            self.arduino.close()
            frames.close()
            if web_preview:
                web_preview.close()
            cv2.destroyAllWindows()

    def run_camera_only(self) -> None:
        if self.config.ai_only:
            LOG.info("Đang chạy AI_ONLY: AI camera quyết định và ghi vật phẩm; không phụ thuộc Arduino")
        else:
            LOG.info("Đang chạy CAMERA_ONLY: chỉ xem camera/model, không ghi dữ liệu API")
        last_logged_label: str | None = None
        last_log_at = 0.0
        inference_interval = 1.0 / self.config.inference_fps
        next_inference_at = 0.0
        web_preview = WebPreview(self.config.preview_port) if self.config.preview_mode == "web" else None
        if web_preview:
            condition = threading.Condition()
            capture_stopped = threading.Event()
            latest: dict[str, Any] = {
                "frame": None,
                "sequence": 0,
                "label": "none",
                "confidence": 0.0,
                "boxes": (),
                "detection_at": 0.0,
            }

            def capture_frames() -> None:
                last_preview_at = 0.0
                while not capture_stopped.is_set():
                    try:
                        frame = self.camera.read()
                    except Exception as error:
                        LOG.warning("Không đọc được camera Pi: %s", error)
                        capture_stopped.wait(0.25)
                        continue

                    with condition:
                        latest["frame"] = frame
                        latest["sequence"] += 1
                        label = latest["label"]
                        confidence = latest["confidence"]
                        boxes = latest["boxes"]
                        detection_age = time.monotonic() - latest["detection_at"]
                        condition.notify_all()

                    now = time.monotonic()
                    if now - last_preview_at >= 0.1:
                        preview_frame = frame.copy()
                        if detection_age <= 2.5:
                            for x1, y1, x2, y2, box_label, box_confidence in boxes:
                                color = (65, 210, 105) if box_label in VALID_LABELS else (0, 190, 255)
                                cv2.rectangle(preview_frame, (x1, y1), (x2, y2), color, 3)
                                text = f"{box_label.upper()} {box_confidence:.2f}"
                                (text_width, text_height), baseline = cv2.getTextSize(
                                    text, cv2.FONT_HERSHEY_SIMPLEX, 0.7, 2
                                )
                                top = max(0, y1 - text_height - baseline - 8)
                                cv2.rectangle(
                                    preview_frame,
                                    (x1, top),
                                    (x1 + text_width + 12, top + text_height + baseline + 8),
                                    color,
                                    cv2.FILLED,
                                )
                                cv2.putText(
                                    preview_frame,
                                    text,
                                    (x1 + 6, top + text_height + 2),
                                    cv2.FONT_HERSHEY_SIMPLEX,
                                    0.7,
                                    (255, 255, 255),
                                    2,
                                    cv2.LINE_AA,
                                )
                        ai_session_open = bool(
                            self.active_session_id
                            and self.active_session_status == "DEPOSITING"
                            and not self.finish_requested
                        )
                        overlay_status = (
                            "AI: PHIEN MO" if ai_session_open else "AI: CHO PHIEN"
                        ) if self.config.ai_only else "CAMERA ONLY"
                        cv2.putText(
                            preview_frame,
                            f"{overlay_status} | {label} {confidence:.2f}",
                            (20, 35),
                            cv2.FONT_HERSHEY_SIMPLEX,
                            0.9,
                            (0, 255, 0) if label in VALID_LABELS else (0, 255, 255),
                            2,
                        )
                        web_preview.update(preview_frame)
                        last_preview_at = now

            capture_thread = threading.Thread(
                target=capture_frames,
                name="camera-preview-capture",
                daemon=True,
            )
            capture_thread.start()
            sequence = 0
        # start-camera-ai.sh chuyển sang CAMERA_ONLY khi lúc khởi động chưa thấy Arduino.
        # Thoát khi Arduino xuất hiện để systemd (Restart=always) chạy lại ở chế độ đầy đủ.
        waiting_for_arduino = env_bool("ARDUINO_MISSING_FALLBACK")
        next_arduino_check = 0.0
        try:
            while True:
                if waiting_for_arduino and time.monotonic() >= next_arduino_check:
                    next_arduino_check = time.monotonic() + 2.0
                    port = self.config.serial_port
                    if (list(list_ports.comports()) if port.lower() == "auto" else Path(port).exists()):
                        LOG.warning("Đã thấy Arduino tại %s; khởi động lại controller ở chế độ đầy đủ", port)
                        break
                if self.config.ai_only:
                    self.refresh_active_session()
                    self.flush_events()
                    self.finalize_if_ready()

                now = time.monotonic()
                if now < next_inference_at:
                    time.sleep(min(0.02, next_inference_at - now))
                    continue

                if web_preview:
                    with condition:
                        condition.wait_for(
                            lambda: latest["frame"] is not None and latest["sequence"] != sequence,
                            timeout=1.0,
                        )
                        if latest["frame"] is None or latest["sequence"] == sequence:
                            continue
                        frame = latest["frame"].copy()
                        sequence = latest["sequence"]
                else:
                    frame = self.camera.read()
                next_inference_at = time.monotonic() + inference_interval

                render_camera_preview = bool(
                    not web_preview
                    and (self.config.show_preview or self.config.preview_mode == "opencv")
                )
                detection, annotated = self.detect(frame, render_preview=render_camera_preview)
                label = detection.label if detection else "none"
                confidence = detection.confidence if detection else 0.0
                if web_preview:
                    with condition:
                        latest["label"] = label
                        latest["confidence"] = confidence
                        latest["boxes"] = detection.boxes if detection else ()
                        latest["detection_at"] = time.monotonic()
                if self.config.ai_only:
                    if self.mode == "IDLE":
                        if self.update_candidate(detection):
                            self.handle_ai_only_detection(detection)
                    elif self.mode == "WAIT_CLEAR":
                        self.clear_frames = self.clear_frames + 1 if detection is None else 0
                        if self.clear_frames >= self.config.clear_frames:
                            self.mode = "IDLE"
                            self.clear_frames = 0
                            self.candidate_label = None
                            self.candidate_frames = 0
                now = time.monotonic()
                if detection and (label != last_logged_label or now - last_log_at >= 1.0):
                    LOG.info("AI: %s (%.3f)", label, confidence)
                    last_logged_label = label
                    last_log_at = now
                elif not detection:
                    last_logged_label = None

                ai_session_open = bool(
                    self.active_session_id
                    and self.active_session_status == "DEPOSITING"
                    and not self.finish_requested
                )
                overlay_status = (
                    "AI: PHIEN MO" if ai_session_open else "AI: CHO PHIEN"
                ) if self.config.ai_only else "CAMERA ONLY"
                cv2.putText(
                    annotated,
                    f"{overlay_status} | {label} {confidence:.2f}",
                    (20, 35),
                    cv2.FONT_HERSHEY_SIMPLEX,
                    0.9,
                    (0, 255, 0) if label in VALID_LABELS else (0, 0, 255),
                    2,
                )
                if not web_preview and (self.config.show_preview or self.config.preview_mode == "opencv"):
                    cv2.imshow("BravoForest AI", annotated)
                    if cv2.waitKey(1) & 0xFF == ord("q"):
                        break
        finally:
            if web_preview:
                capture_stopped.set()
                capture_thread.join(timeout=2.0)
            if web_preview:
                web_preview.close()
            self.camera.close()
            cv2.destroyAllWindows()


def main() -> int:
    logging.basicConfig(
        level=os.getenv("LOG_LEVEL", "INFO").upper(),
        format="%(asctime)s %(levelname)s %(message)s",
    )
    try:
        VisionController(Config.from_environment()).run()
        return 0
    except (ValueError, RuntimeError, serial.SerialException) as error:
        LOG.error("Không thể khởi động controller: %s", error)
        return 1
    except KeyboardInterrupt:
        LOG.info("Đã dừng controller")
        return 0


if __name__ == "__main__":
    sys.exit(main())
