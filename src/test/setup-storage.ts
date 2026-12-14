/**
 * 全局测试 setup：安装内存版 Web Storage。
 *
 * Node >= 25 默认在全局对象上暴露实验性的 `localStorage` / `sessionStorage`，
 * 未传 `--localstorage-file` 时其值为 undefined，会遮蔽 jsdom 提供的实现。
 * 这里在 globalThis 和 window 上统一安装确定性的内存实现，让测试结果与
 * Node 版本无关；每个测试前重建一份，避免存储状态在测试之间泄漏。
 *
 * 仅在 DOM 环境（jsdom / happy-dom）生效，`@vitest-environment node` 的
 * 服务端测试保持原样。
 */
import { beforeEach } from "vitest";

export type StorageName = "localStorage" | "sessionStorage";

export function createMemoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear() {
      data.clear();
    },
    getItem(key: string) {
      const k = String(key);
      return data.has(k) ? data.get(k)! : null;
    },
    key(index: number) {
      return Array.from(data.keys())[index] ?? null;
    },
    removeItem(key: string) {
      data.delete(String(key));
    },
    setItem(key: string, value: string) {
      data.set(String(key), String(value));
    },
  };
}

function hasDom(): boolean {
  return typeof window !== "undefined";
}

export function installMemoryStorage(
  name: StorageName,
  storage: Storage = createMemoryStorage(),
): Storage {
  const targets = new Set<object>([globalThis]);
  if (hasDom()) targets.add(window);
  for (const target of targets) {
    Object.defineProperty(target, name, {
      value: storage,
      configurable: true,
      enumerable: true,
      writable: true,
    });
  }
  return storage;
}

function installAll(): void {
  if (!hasDom()) return;
  installMemoryStorage("localStorage");
  installMemoryStorage("sessionStorage");
}

installAll();
beforeEach(installAll);
