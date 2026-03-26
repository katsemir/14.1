Практична робота 14.1 — Варіант 1

## Edge architecture diagram
```mermaid
graph LR
    A[Локальні датчики] --> B[OpenHAB Rule Engine]
    B --> C[Локальні рішення]
    C --> D[Світло / вентиляція / сигналізація]
    B --> E[(rrd4j)]
    B --> F[(MapDB)]
    G[Локальний MQTT broker] --> B
    H[Basic UI + static dashboard] --> B
    I((Cloud)) -. не потрібен .- B
```

## Що реалізовано
- **Local processing**: rules у `conf/automation/js/edge_gateway.js`
- **Autonomous decision-making**:
  - автоматичне вмикання світла за рухом і низькою освітленістю
  - локальне керування вентиляцією за температурою і вологістю
  - аварійний сигнал у degraded offline-режимі
- **Offline operations**:
  - перемикання у `EDGE_ONLY`
  - локальний backup-маркер
  - прапорець recovery sync після відновлення з'єднання
- **Local dashboard**:
  - `Basic UI` sitemap
  - статична HTML-сторінка без CDN
- **Persistence**:
  - `rrd4j` для телеметрії
  - `MapDB` для станів після перезапуску

## Offline operation strategy
1. За замовчуванням система вважається **offline-first**.
2. Якщо `Internet_Reachable = OFF`, rules залишаються активними локально.
3. Після `Internet_Reachable = ON` ставиться прапорець `Recovery_Sync_Requested`.
4. Раз на 6 годин спрацьовує локальний backup / snapshot marker.
5. При проблемах з локальним сховищем та відкритті дверей у offline режимі активується сирена.

## Performance characteristics
- Всі рішення обробляються в межах локального runtime OpenHAB
- Немає витрат на HTTP API у хмару
- Дані зберігаються локально, тому затримка мінімальна
- Підходить для edge hardware: mini PC, Raspberry Pi, старий Mac mini

## Як запустити

У терміналі виконай:
   ```bash
   docker compose up -d
   ```
Відкрий:
   - `http://localhost:8080`
   - `http://localhost:8080/basicui/app?sitemap=edge_gateway`
   - `http://localhost:8080/static/index.html`