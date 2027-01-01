// A fake mqtt.js client: what the app subscribed to, and the broker side
// (connect, deliver a message, refuse, fail, answer a command).

import { EventEmitter } from 'node:events';

export class FakeMqttClient extends EventEmitter {
  constructor(config, options) {
    super();
    this.config = config;
    this.options = options;
    this.connected = false;
    this.subscriptions = [];
    this.published = [];
    this.outgoing = new Set();
    /** The reason code every command is answered with; undefined: no answer. */
    this.autoAck = 0;
    this.ended = false;
  }

  subscribe(topics, options, callback) {
    this.subscriptions.push(...[].concat(topics));
    const answer = () => callback?.(this.subscribeError ?? null, []);
    if (this.holdSubscribe) {
      this.releaseSubscribe = answer;
    } else {
      answer();
    }
  }

  unsubscribe(topics, callback) {
    const gone = new Set([].concat(topics));
    this.subscriptions = this.subscriptions.filter((t) => !gone.has(t));
    this.unsubscribed = (this.unsubscribed ?? 0) + 1;
    callback?.(null);
  }

  /** QoS 1: kept in `outgoing` until the broker answers (`ack`) or it is removed. */
  publish(topic, payload, options) {
    this.lastId = (this.lastId ?? 0) + 1;
    this.published.push({ topic, payload: String(payload), ...options });
    this.outgoing.add(this.lastId);
    if (this.autoAck !== undefined) {
      const id = this.lastId;
      queueMicrotask(() => this.ack(this.autoAck, id));
    }
  }

  getLastMessageId() {
    return this.lastId;
  }

  removeOutgoingMessage(id) {
    this.outgoing.delete(id);
  }

  ack(reasonCode, messageId = this.lastId) {
    this.outgoing.delete(messageId);
    this.emit('packetreceive', { cmd: 'puback', messageId, reasonCode });
  }

  end() {
    this.ended = true;
    this.connected = false;
  }

  // --- The broker side ---
  open() {
    this.connected = true;
    this.emit('packetreceive', { cmd: 'connack' });
    this.emit('connect');
  }

  close() {
    this.connected = false;
    this.emit('close');
  }

  refuse(code = 5) {
    const err = new Error('Connection refused: Not authorized');
    err.code = code;
    this.emit('error', err);
    this.emit('close');
  }

  deliver(topic, payload, { retain = false } = {}) {
    this.emit('message', topic, Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload)), {
      retain,
    });
  }
}

/** A connect function for the app, keeping every client it creates. */
export function fakeConnector() {
  const clients = [];
  return {
    clients,
    get last() {
      return clients.at(-1);
    },
    connect: (config, options) => {
      const client = new FakeMqttClient(config, options);
      clients.push(client);
      return client;
    },
  };
}
