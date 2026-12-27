# Notes

A small notes API on Flask. Create the environment once, then start it:

```sh
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
.venv/bin/python app.py
```

It listens on the `PORT` in `.env`. Production starts it with `ENV_FILE=.env.production`.

```sh
curl -X POST localhost:$PORT/notes -H 'content-type: application/json' -d '{"text":"buy tea"}'
curl localhost:$PORT/notes
```
