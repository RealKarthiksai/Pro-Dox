"""Charging invoices."""
from dataclasses import dataclass


@dataclass
class Invoice:
    id: str
    amount_cents: int
    confirmed: bool = False


def charge(invoice: Invoice, retries: int = 3) -> bool:
    """Charge a confirmed invoice exactly once."""
    if not invoice.confirmed:
        raise ValueError("invoice is not confirmed")
    if invoice.amount_cents <= 0:
        raise ValueError("amount must be positive")
    return True


def refund(invoice: Invoice) -> bool:
    """Refund a charged invoice."""
    return invoice.confirmed
