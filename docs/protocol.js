/**
 * ENGWE BLE Protocol – Web Bluetooth compatible module
 * Exact port of the verified TypeScript protocol (ENGWE E26 3.0 Pro · 218CAN)
 */

(function (global) {
  'use strict';

  const ENGWE_SERVICE_UUID = '00001820-0000-1000-8000-00805f9b34fb';
  const ENGWE_WRITE_CHAR_UUID = '00001822-0000-1000-8000-00805f9b34fb';
  const ENGWE_NOTIFY_CHAR_UUID = '00001821-0000-1000-8000-00805f9b34fb';

  const CMD_STATUS = 0x2a63;
  const CMD_WHEEL = 0x2a64;
  const CMD_IDENTITY_REPLY = 0xff01;
  const CMD_LOCK_STATE = 0x0109;
  const CMD_SPEED_ECHO = 0x2a65;
  const CMD_LIGHTS_ECHO = 0x0597;
  const CMD_ASSIST_ECHO = 0x1009;

  const VERIFIED_MODEL = 'ENGWE_Omni_ebike1100EU317';

  function hexToBytes(hex) {
    const bytes = new Uint8Array(hex.length / 2);
    for (let i = 0; i < hex.length; i += 2) {
      bytes[i / 2] = parseInt(hex.substring(i, i + 2), 16);
    }
    return bytes;
  }

  function bytesToHex(bytes) {
    return Array.from(bytes)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }

  function crc16modbus(data) {
    let crc = 0xffff;
    for (let i = 0; i < data.length; i++) {
      crc ^= data[i];
      for (let j = 0; j < 8; j++) {
        if (crc & 0x0001) {
          crc = (crc >>> 1) ^ 0xa001;
        } else {
          crc >>>= 1;
        }
      }
    }
    return crc;
  }

  function crc16modbusBytes(data) {
    const crc = crc16modbus(data);
    return [(crc >> 8) & 0xff, crc & 0xff];
  }

  const EngweCommands = {
    speed16: hexToBytes('456E2A6500011056237765'),
    speed25: hexToBytes('456E2A6500011950E37765'),
    speed32: hexToBytes('456E2A6500012042237765'),
    speed45: hexToBytes('456E2A6500012D87E27765'),

    lightsOn: hexToBytes('456E05970001FFA4857765'),
    lightsOff: hexToBytes('456E0597000100E4C57765'),

    assist0: hexToBytes('456E1009000100CFE77765'),
    assist1: hexToBytes('456E10090001010F267765'),
    assist2: hexToBytes('456E10090001020E667765'),
    assist3: hexToBytes('456E1009000103CEA77765'),
    assist4: hexToBytes('456E10090001040CE67765'),
    assist5: hexToBytes('456E1009000105CC277765'),

    lock: hexToBytes('456E0108000102F19B7765'),
    unlock: hexToBytes('456E0108000101F0DB7765'),

    readIdentity: hexToBytes('456E24110002FF010CDB7765'),
  };

  const speedCommands = {
    16: EngweCommands.speed16,
    25: EngweCommands.speed25,
    32: EngweCommands.speed32,
    45: EngweCommands.speed45,
  };

  const assistCommands = {
    0: EngweCommands.assist0,
    1: EngweCommands.assist1,
    2: EngweCommands.assist2,
    3: EngweCommands.assist3,
    4: EngweCommands.assist4,
    5: EngweCommands.assist5,
  };

  /**
   * Parse frames from a rolling buffer and return { frames, remaining }.
   * Safely handles split BLE notifications (e.g. 20-byte MTU chunks on iOS/Bluefy).
   */
  function parseFramesWithRemainder(buffer) {
    const frames = [];
    let i = 0;

    while (i <= buffer.length - 2) {
      if (buffer[i] !== 0x45 || buffer[i + 1] !== 0x6e) {
        i++;
        continue;
      }

      // Need at least 6 bytes for header (start + cmd + length)
      if (i + 6 > buffer.length) {
        break;
      }

      const cmd1 = buffer[i + 2];
      const cmd2 = buffer[i + 3];
      const length = (buffer[i + 4] << 8) | buffer[i + 5];

      // Sanity check against corrupted length bytes
      if (length > 512) {
        i += 2;
        continue;
      }

      const totalSize = 2 + 2 + 2 + length + 2 + 2;
      if (i + totalSize > buffer.length) {
        // Incomplete frame – wait for next BLE notification chunk
        break;
      }

      const payloadStart = i + 6;
      const payload = buffer.slice(payloadStart, payloadStart + length);

      const crcHigh = buffer[i + 6 + length];
      const crcLow = buffer[i + 7 + length];

      const endOk =
        buffer[i + 8 + length] === 0x77 &&
        buffer[i + 9 + length] === 0x65;

      const crcInput = buffer.slice(i + 2, i + 6 + length);
      const [expectedHigh, expectedLow] = crc16modbusBytes(crcInput);
      const crcOk = crcHigh === expectedHigh && crcLow === expectedLow;

      frames.push({
        command: (cmd1 << 8) | cmd2,
        payload,
        valid: crcOk && endOk,
      });

      i += totalSize;
    }

    // Keep trailing bytes if a partial frame start is present
    let remaining;
    if (i < buffer.length) {
      // If only 1 trailing byte remains and it's not 0x45, discard it
      if (buffer.length - i === 1 && buffer[i] !== 0x45) {
        remaining = new Uint8Array(0);
      } else {
        remaining = buffer.slice(i);
      }
    } else {
      remaining = new Uint8Array(0);
    }

    // Cap buffer to avoid unbounded memory growth on noise
    if (remaining.length > 1024) {
      remaining = new Uint8Array(0);
    }

    return { frames, remaining };
  }

  function parseStatusFrame(payload) {
    if (!payload || payload.length < 54) return null;

    const speed = ((payload[0] << 8) | payload[1]) * 0.1;
    const maxSpeed = ((payload[2] << 8) | payload[3]) * 0.1;
    const odometer = ((payload[16] << 8) | payload[17]) * 0.1;
    const assistLevel = payload[18];
    const battery = payload[21];
    const lights = payload[28] === 0xff;
    const temperature = payload[36];
    const batteryHealth = payload[37];
    const powerFlag1 = payload[39];
    const powerFlag2 = payload[40];
    const voltage = ((payload[42] << 8) | payload[43]) * 0.01;
    const rideTime = (payload[48] << 8) | payload[49];

    return {
      speedKmh: Math.round(speed * 10) / 10,
      maxSpeedKmh: Math.round(maxSpeed * 10) / 10,
      odometer: Math.round(odometer * 10) / 10,
      assistLevel,
      batteryPct: battery,
      lightsOn: lights,
      temperatureC: temperature,
      batteryHealth,
      powerFlag1,
      powerFlag2,
      voltage: Math.round(voltage * 100) / 100,
      rideTimeMin: rideTime,
      isOn: powerFlag1 !== 0 && powerFlag2 !== 0,
    };
  }

  function parseIdentityFrame(payload) {
    let end = payload.indexOf(0);
    if (end < 0) end = payload.length;
    return String.fromCharCode(...payload.slice(0, end));
  }

  const EngweProtocol = {
    ENGWE_SERVICE_UUID,
    ENGWE_WRITE_CHAR_UUID,
    ENGWE_NOTIFY_CHAR_UUID,
    CMD_STATUS,
    CMD_WHEEL,
    CMD_IDENTITY_REPLY,
    CMD_LOCK_STATE,
    CMD_SPEED_ECHO,
    CMD_LIGHTS_ECHO,
    CMD_ASSIST_ECHO,
    VERIFIED_MODEL,
    EngweCommands,
    speedCommands,
    assistCommands,
    hexToBytes,
    bytesToHex,
    crc16modbus,
    crc16modbusBytes,
    parseFramesWithRemainder,
    parseStatusFrame,
    parseIdentityFrame,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = EngweProtocol;
  } else {
    global.EngweProtocol = EngweProtocol;
  }
})(typeof window !== 'undefined' ? window : globalThis);
