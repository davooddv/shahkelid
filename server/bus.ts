// The panel's event bus, on its own so any module can use it without loading the agent engine.
import { EventEmitter } from 'node:events';

export const bus = new EventEmitter();
bus.setMaxListeners(200);
