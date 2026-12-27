# Orders API

Takes orders for the Corner Shop. Start it with `bun run start`. It listens on the `PORT` in `.env`.

```sh
curl -X POST localhost:$PORT/orders -H 'content-type: application/json' \
  -d '{"customer":"ada","items":[{"sku":"TEA-01","quantity":2}]}'
curl localhost:$PORT/reports/stock
```
