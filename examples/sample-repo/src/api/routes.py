"""HTTP routes for invoices (framework import omitted in this sample)."""
from billing.charge import Invoice, charge

app = None  # the web framework application object lives here


@app.get("/invoices")
def list_invoices():
    return []


@app.post("/invoices")
def create_invoice(payload: dict):
    return charge(Invoice(id=payload["id"], amount_cents=payload["amount_cents"], confirmed=True))
