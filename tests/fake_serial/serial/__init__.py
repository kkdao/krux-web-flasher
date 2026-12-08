"""A scripted K210 behind pyserial's interface.

tests/record_ktool.py puts this folder first on sys.path so that the real,
unmodified ktool.py talks to this instead of a board. Everything ktool does
to the port is appended to EVENTS, and the device answers the way the ROM
loader and ktool's second stage loader do (a two byte "op, OK" reply).
"""

import hashlib

PARITY_NONE = "N"
STOPBITS_ONE = 1
EIGHTBITS = 8

EVENTS = []

OK = 0xE0
# op -> reply payload (None: the device sends nothing back)
FLASH_ID_REPLY = bytes([0xDE, OK]) + bytes(14) + bytes([0xEF, 0x40, 0x18]) + bytes(8)
REPLIES = {
    0xC2: bytes([0xC2, OK]),   # ROM: greeting
    0xC3: bytes([0xC3, OK]),   # ROM: write to memory
    0xC5: None,                # ROM: start the loaded program
    0xD2: bytes([0xD2, OK]),   # loader: greeting
    0xD4: bytes([0xD4, OK]),   # loader: write to flash
    0xD6: None,                # loader: change speed
    0xD7: bytes([0xD7, OK]),   # loader: start the flash chip
    0xDE: FLASH_ID_REPLY,      # loader: flash chip id (27 bytes)
}


def _slip(payload):
    body = payload.replace(b"\xdb", b"\xdb\xdd").replace(b"\xc0", b"\xdb\xdc")
    return b"\xc0" + body + b"\xc0"


def _unslip(frame):
    assert frame[:1] == b"\xc0" and frame[-1:] == b"\xc0", "not one SLIP frame"
    body = frame[1:-1]
    assert b"\xc0" not in body, "more than one frame in a single write"
    return body.replace(b"\xdb\xdc", b"\xc0").replace(b"\xdb\xdd", b"\xdb")


class Serial:
    def __init__(self, port=None, baudrate=115200, parity=None, stopbits=None,
                 bytesize=None, timeout=None):
        self._baudrate = baudrate
        self._rx = bytearray()
        EVENTS.append(["open", baudrate])

    @property
    def baudrate(self):
        return self._baudrate

    @baudrate.setter
    def baudrate(self, value):
        if value != self._baudrate:
            EVENTS.append(["baud", value])
        self._baudrate = value

    def isOpen(self):
        return True

    def setDTR(self, value):
        EVENTS.append(["dtr", bool(value)])

    def setRTS(self, value):
        EVENTS.append(["rts", bool(value)])

    def inWaiting(self):
        return len(self._rx)

    def flushInput(self):
        self._rx.clear()

    def flushOutput(self):
        pass

    def close(self):
        EVENTS.append(["close"])

    def write(self, data):
        data = bytes(data)
        EVENTS.append(["write", len(data), hashlib.sha256(data).hexdigest(),
                       data[:24].hex()])
        op = _unslip(data)[0]
        if op not in REPLIES:
            raise AssertionError("the scripted K210 does not know op 0x%02x" % op)
        reply = REPLIES[op]
        if reply is not None:
            self._rx += _slip(reply)
        return len(data)

    def read(self, size=1):
        out = bytes(self._rx[:size])
        del self._rx[:size]
        return out
