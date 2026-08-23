import { describe, expect, it } from "vitest";
import { RpcLimiter, clientKey } from "@/lib/server/rpcLimit";

// Лимитер проверяется по времени, а не по числу вызовов: `now` инъектируется, чтобы тест не спал.

describe("RpcLimiter", () => {
  it("пропускает всплеск до burst и отбивает следующий запрос", () => {
    const l = new RpcLimiter({ rate: 10, burst: 3 });
    expect(l.take("a", 0).allowed).toBe(true);
    expect(l.take("a", 0).allowed).toBe(true);
    expect(l.take("a", 0).allowed).toBe(true);
    expect(l.take("a", 0)).toMatchObject({ allowed: false });
  });

  it("восстанавливает токены со временем, а не по числу попыток", () => {
    const l = new RpcLimiter({ rate: 10, burst: 2 });
    l.take("a", 0);
    l.take("a", 0);
    expect(l.take("a", 0).allowed).toBe(false);
    // 10 req/s => один токен за 100 мс.
    expect(l.take("a", 100).allowed).toBe(true);
  });

  it("не копит больше burst за долгий простой", () => {
    const l = new RpcLimiter({ rate: 10, burst: 2 });
    l.take("a", 0);
    l.take("a", 0);
    // Час простоя не должен давать час токенов — иначе первая же секунда после паузы безлимитна.
    expect(l.take("a", 3_600_000).allowed).toBe(true);
    expect(l.take("a", 3_600_000).allowed).toBe(true);
    expect(l.take("a", 3_600_000).allowed).toBe(false);
  });

  it("считает клиентов по отдельности: сосед по NAT не должен топить соседа", () => {
    const l = new RpcLimiter({ rate: 10, burst: 1 });
    expect(l.take("a", 0).allowed).toBe(true);
    expect(l.take("a", 0).allowed).toBe(false);
    expect(l.take("b", 0).allowed).toBe(true);
  });

  it("retry-after никогда не ноль: иначе клиент вернётся тем же миллисекундным циклом", () => {
    const l = new RpcLimiter({ rate: 1000, burst: 1 });
    l.take("a", 0);
    const d = l.take("a", 0);
    expect(d.allowed).toBe(false);
    expect(d.allowed === false && d.retryAfterSec).toBeGreaterThanOrEqual(1);
  });

  it("rate 0 выключает лимитер целиком — так его снимают на стенде", () => {
    const l = new RpcLimiter({ rate: 0 });
    for (let i = 0; i < 100; i++) expect(l.take("a", 0).allowed).toBe(true);
  });
});

describe("clientKey", () => {
  it("предпочитает cf-connecting-ip: его ставит и перезаписывает сам Cloudflare", () => {
    const h = new Headers({ "cf-connecting-ip": "1.2.3.4", "x-forwarded-for": "9.9.9.9" });
    expect(clientKey(h)).toBe("1.2.3.4");
  });

  it("из x-forwarded-for берёт первый хоп, а не последний", () => {
    // Прокси по дороге дописывают справа; правый край — ближайший прокси, а не клиент.
    expect(clientKey(new Headers({ "x-forwarded-for": "1.2.3.4, 10.0.0.1, 10.0.0.2" }))).toBe("1.2.3.4");
  });

  it("без заголовков даёт один общий ключ, а не пустой", () => {
    // Пустая строка склеила бы всех в ключ "", что тоже общий, но выглядело бы как ошибка.
    expect(clientKey(new Headers())).toBe("unknown");
    expect(clientKey(new Headers({ "x-forwarded-for": " , " }))).toBe("unknown");
  });
});
