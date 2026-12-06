import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { StateManager } from '../../src/core/state-manager.js';
import { OutcomeStore } from '../../src/core/outcome-store.js';
import { EvolutionEngine } from '../../src/core/evolution-engine.js';
import { StorageReadError } from '../../src/utils/json-store.js';

describe('存储失败不得默认覆盖', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'puax-store-safety-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('损坏会话文件在读写时显式报错且原件不变', () => {
    const file = join(dir, 'session-state.json');
    const manager = new StateManager(dir);
    const state = manager.getSessionState('session-1');
    writeFileSync(file, '{broken', 'utf-8');
    expect(() => manager.getSessionState('session-2')).toThrow(StorageReadError);
    expect(() => manager.saveSessionState(state)).toThrow(StorageReadError);
    expect(readFileSync(file, 'utf-8')).toBe('{broken');
  });

  it('其他进程写入后长驻缓存失效', () => {
    const file = join(dir, 'session-state.json');
    const manager = new StateManager(dir);
    manager.setPressureLevel('session-1', 1);
    const raw = JSON.parse(readFileSync(file, 'utf-8')) as Record<string, { pressureLevel: number }>;
    raw['session-1'].pressureLevel = 4;
    raw['session-external'] = { ...raw['session-1'], pressureLevel: 2 };
    writeFileSync(file, JSON.stringify(raw, null, 2), 'utf-8');
    expect(manager.getPressureLevel('session-1')).toBe(4);
    expect(manager.getPressureLevel('session-external')).toBe(2);
  });

  it('战绩与进化存储损坏不得被空数据覆盖', () => {
    const outcomeFile = join(dir, 'outcome-weights.json');
    writeFileSync(outcomeFile, '{bad', 'utf-8');
    const outcomes = new OutcomeStore(dir);
    expect(() => outcomes.record('role', true)).toThrow(StorageReadError);
    expect(readFileSync(outcomeFile, 'utf-8')).toBe('{bad');

    const evolutionFile = join(dir, 'evolution.json');
    writeFileSync(evolutionFile, '{bad-evolution', 'utf-8');
    const evolution = new EvolutionEngine(dir);
    expect(() => evolution.load()).toThrow(StorageReadError);
    expect(readFileSync(evolutionFile, 'utf-8')).toBe('{bad-evolution');
  });
});
