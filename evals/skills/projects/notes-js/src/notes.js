import { logger } from "./logger.js";

const notes = [];

export const addNote = async (text) => {
	if (typeof text !== "string" || text.trim() === "") throw new Error("A note needs text");
	const note = { id: notes.length + 1, text };
	notes.push(note);
	logger.info("note added", { id: note.id });
	return note;
};

export const listNotes = async () => {
	logger.info("notes listed", { count: notes.length });
	return notes;
};
