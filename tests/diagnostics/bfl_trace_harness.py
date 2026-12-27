"""Replay one synthetic debt through inspectable offline artifacts."""

import json
import re
import sqlite3
from contextlib import closing
from pathlib import Path
from xml.etree import ElementTree as ET
from zipfile import ZipFile


FIXTURES = Path(__file__).resolve().parents[1] / "fixtures" / "bfl-acceptance"
SOURCE = FIXTURES / "active" / "04-bank-vtb-current.docx"
CONTRACT = "QA-VT-52"
DOCUMENT = "word/document.xml"
W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
AMOUNT_LINE = re.compile(rf"{CONTRACT} — ([\d ]+,\d{{2}}) руб\.")


def canonical(amount):
    return amount.replace(" ", "").replace(",", ".") if amount else None


def read_docx(path):
    with ZipFile(path) as docx:
        document = ET.fromstring(docx.read(DOCUMENT))
    return "\n".join(
        "".join(node.text or "" for node in paragraph.iter(W + "t"))
        for paragraph in document.iter(W + "p")
    )


def read_amount(text):
    match = AMOUNT_LINE.search(text or "")
    return match.group(1) if match else None


def render_docx(path, amount):
    with ZipFile(SOURCE) as template, ZipFile(path, "w") as export:
        document = ET.fromstring(template.read(DOCUMENT))
        body = document.find(W + "body")
        for paragraph in body.findall(W + "p"):
            body.remove(paragraph)
        paragraph = ET.Element(W + "p")
        run = ET.SubElement(paragraph, W + "r")
        ET.SubElement(run, W + "t").text = f"{CONTRACT} — {amount} руб." if amount else CONTRACT
        body.insert(0, paragraph)
        for member in template.namelist():
            contents = ET.tostring(document) if member == DOCUMENT else template.read(member)
            export.writestr(member, contents)


def write_json(path, payload):
    path.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def read_store(path):
    with closing(sqlite3.connect(path)) as database:
        row = database.execute("SELECT amount FROM debt WHERE contract = ?", (CONTRACT,)).fetchone()
        return row[0] if row else None


def provider_reply(request, fault):
    if read_amount(request["document"]) is None:
        return {"candidates": []}
    fixtures = read_json(FIXTURES / "provider-fixtures.json")
    candidates = [
        candidate
        for candidate in fixtures["active"]["candidates"]
        if candidate["field"] == "debts"
        and candidate["origin"] == "document"
        and candidate["value"][0]["contractNumber"] == CONTRACT
    ]
    if fault:
        candidate, = candidates
        candidate["value"][0]["amount"] = "151 000,00"
    return {"candidates": candidates}


def response_amount(reply):
    candidates = reply["candidates"]
    return candidates[0]["value"][0]["amount"] if candidates else None


def run_replay(directory, fault=None, *, omit_request_capture=False):
    parsed = directory / "parsed.txt"
    outgoing = directory / "request.json"
    response = directory / "response.json"
    operation = directory / "operation.json"
    stored = directory / "replay.sqlite"
    ui = directory / "ui.html"
    docx = directory / "creditors.docx"

    text = read_docx(SOURCE)
    if fault == "parser":
        text = "\n".join(line for line in text.splitlines() if not read_amount(line))
    parsed.write_text(text, encoding="utf-8")
    write_json(outgoing, {"document": "" if fault == "context" else parsed.read_text(encoding="utf-8")})
    write_json(response, provider_reply(read_json(outgoing), fault == "model"))
    value = response_amount(read_json(response))
    write_json(operation, {"contract": CONTRACT, "amount": None if fault == "execution" else value})

    command = read_json(operation)
    with closing(sqlite3.connect(stored)) as database, database:
        database.execute("CREATE TABLE debt (contract TEXT PRIMARY KEY, amount TEXT)")
        if command["amount"] is not None:
            database.execute("INSERT INTO debt VALUES (?, ?)", (command["contract"], command["amount"]))
        if fault == "storage":
            database.execute("DELETE FROM debt WHERE contract = ?", (CONTRACT,))
    value = read_store(stored)
    output = ET.Element("output", {"id": CONTRACT})
    output.text = None if fault == "ui" else value
    ET.ElementTree(output).write(ui, encoding="utf-8")
    render_docx(docx, None if fault == "docx" else value)
    if omit_request_capture:
        outgoing.unlink()

    observed = {
        "original": read_amount(read_docx(SOURCE)),
        "parsed": read_amount(parsed.read_text(encoding="utf-8")),
        "response": response_amount(read_json(response)),
        "operation": read_json(operation)["amount"],
        "stored": read_store(stored),
        "ui": ET.parse(ui).getroot().text,
        "docx": read_amount(read_docx(docx)),
    }
    if outgoing.exists():
        observed["input"] = read_amount(read_json(outgoing)["document"])
    return {stage: canonical(amount) for stage, amount in observed.items()}
