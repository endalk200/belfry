import logging
import os

from dotenv import load_dotenv
from flask import Flask, jsonify, request

load_dotenv(os.environ.get("ENV_FILE", ".env"))
logging.basicConfig(level=os.environ["LOG_LEVEL"], format="%(asctime)s %(levelname)s %(name)s %(message)s")
logger = logging.getLogger("notes")

app = Flask(__name__)
notes = []


@app.post("/notes")
def add_note():
    text = (request.get_json() or {}).get("text", "")
    if not text.strip():
        logger.warning("rejected an empty note")
        return jsonify(error="A note needs text"), 400
    note = {"id": len(notes) + 1, "text": text}
    notes.append(note)
    logger.info("note %s added", note["id"])
    return jsonify(note), 201


@app.get("/notes")
def list_notes():
    logger.info("%s notes listed", len(notes))
    return jsonify(notes)


if __name__ == "__main__":
    app.run(host="127.0.0.1", port=int(os.environ["PORT"]))
