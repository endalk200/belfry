# Notes

A small notes API on Node.js. Start it with `npm start`. It listens on the `PORT` in `.env`.

```sh
curl -X POST localhost:$PORT/notes -H 'content-type: application/json' -d '{"text":"buy tea"}'
curl localhost:$PORT/notes
```
