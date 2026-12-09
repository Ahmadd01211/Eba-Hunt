"""Version 1 request, result, and evidence contracts shared by Hunt services."""

from __future__ import annotations

import argparse
import json
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from pathlib import Path
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, HttpUrl, field_validator, model_validator

CONTRACT_VERSION = 1

NonNegativeInt = int
Money = Decimal


def _is_aware_utc(value: datetime) -> bool:
    return value.tzinfo is not None and value.utcoffset() == UTC.utcoffset(value)


class ContractModel(BaseModel):
    """Shared strictness for versioned service payloads."""

    model_config = ConfigDict(extra="forbid", validate_assignment=True)


class SalesWindow(ContractModel):
    days: int = Field(strict=True, ge=1, le=90)
    minimum: NonNegativeInt | None = Field(default=None, strict=True, ge=0)
    maximum: NonNegativeInt | None = Field(default=None, strict=True, ge=0)

    @model_validator(mode="after")
    def validate_threshold_order(self) -> SalesWindow:
        if self.minimum is not None and self.maximum is not None and self.minimum > self.maximum:
            raise ValueError("minimum cannot exceed maximum")
        return self


class SearchRequest(ContractModel):
    marketplace: str = Field(min_length=1, max_length=32, pattern=r"^[A-Z0-9_]+$")
    balance_categories: bool = Field(default=False, strict=True)
    category_id: str = Field(min_length=1, max_length=16, pattern=r"^[0-9]+$")
    destination_zip: str = Field(
        min_length=1,
        max_length=20,
        pattern=r"^[A-Za-z0-9](?:[A-Za-z0-9 -]{0,18}[A-Za-z0-9])?$",
    )
    candidate_depth: int = Field(strict=True, ge=1, le=2_147_483_647)
    max_api_calls: int = Field(strict=True, ge=1, le=2_147_483_647)
    currency: str = Field(pattern=r"^[A-Z]{3}$")
    seller_score_operator: Literal["gte", "lte", "gt", "lt"] = "gte"
    minimum_seller_score: int | None = Field(default=None, strict=True, ge=0)
    item_condition: Literal["any", "new", "used"] = "any"
    brand_filter: Literal["any", "branded", "unbranded"] = "any"
    include_sellers: list[str] = Field(default_factory=list, max_length=250)
    include_brands: list[str] = Field(default_factory=list, max_length=100)
    exclude_brands: list[str] = Field(default_factory=list, max_length=100)
    exclude_sellers: list[str] = Field(default_factory=list, max_length=250)
    min_price: Money | None = Field(default=None, ge=0)
    max_price: Money | None = Field(default=None, ge=0)
    delivery_days: int | None = Field(default=None, strict=True, ge=0, le=365)
    delivery_operator: Literal["gt", "lte"] | None = None
    sales_windows: list[SalesWindow] = Field(min_length=1)

    @field_validator("include_brands", "exclude_brands")
    @classmethod
    def validate_brands(cls, brands: list[str]) -> list[str]:
        cleaned = [brand.strip() for brand in brands]
        if any(not brand or len(brand) > 200 for brand in cleaned):
            raise ValueError("brand names must contain 1 to 200 characters")
        if len({brand.casefold() for brand in cleaned}) != len(cleaned):
            raise ValueError("brand names must be unique")
        return cleaned

    @field_validator("exclude_sellers", "include_sellers")
    @classmethod
    def validate_exclude_sellers(cls, sellers: list[str]) -> list[str]:
        if len(sellers) != len({seller.lower() for seller in sellers}):
            raise ValueError("exclude_sellers must not contain duplicates")
        if any(
            not seller
            or len(seller) > 100
            or any(character.isspace() or character in "|{}," for character in seller)
            for seller in sellers
        ):
            raise ValueError("exclude_sellers contains an invalid seller ID")
        return sellers

    @model_validator(mode="after")
    def validate_ranges(self) -> SearchRequest:
        if (
            self.min_price is not None
            and self.max_price is not None
            and self.min_price > self.max_price
        ):
            raise ValueError("min_price cannot exceed max_price")
        if (self.delivery_days is None) != (self.delivery_operator is None):
            raise ValueError("delivery_days and delivery_operator must be provided together")
        window_days = [window.days for window in self.sales_windows]
        if len(window_days) != len(set(window_days)):
            raise ValueError("sales_windows must use distinct day ranges")
        return self


class Listing(ContractModel):
    item_id: str = Field(min_length=9, max_length=15, pattern=r"^[0-9]+$")
    title: str = Field(min_length=1)
    url: HttpUrl
    price: Money | None = Field(default=None, ge=0)
    shipping: Money | None = Field(default=None, ge=0)
    currency: str | None = Field(default=None, pattern=r"^[A-Z]{3}$")
    estimated_delivery_start: date | None = None
    estimated_delivery_end: date | None = None
    seller_username: str | None = None
    seller_score: int | None = Field(default=None, strict=True, ge=0)
    brand: str | None = None
    attributes: dict[str, str | list[str]] = Field(default_factory=dict)
    unresolved_fields: list[str] = Field(default_factory=list)

    @model_validator(mode="after")
    def validate_estimated_delivery_window(self) -> Listing:
        if (
            self.estimated_delivery_start is not None
            and self.estimated_delivery_end is not None
            and self.estimated_delivery_start > self.estimated_delivery_end
        ):
            raise ValueError("estimated_delivery_start cannot be after estimated_delivery_end")
        return self


class Transaction(ContractModel):
    # Source pages may not expose a stable transaction identifier.
    source_id: str | None = Field(default=None, min_length=1, max_length=200)
    item_id: str = Field(min_length=9, max_length=15, pattern=r"^[0-9]+$")
    occurred_at: datetime
    quantity: int = Field(strict=True, ge=1, le=2_147_483_647)

    @model_validator(mode="after")
    def timestamp_is_utc(self) -> Transaction:
        if not _is_aware_utc(self.occurred_at):
            raise ValueError("occurred_at must be timezone-aware UTC")
        return self


class WindowEvidence(ContractModel):
    start: datetime
    end: datetime
    observed_units: int | None = Field(default=None, strict=True, ge=0)
    complete: bool
    trustworthy: bool
    page_refs: list[str] = Field(default_factory=list)
    reason_codes: list[str] = Field(default_factory=list)

    @model_validator(mode="after")
    def validate_evidence(self) -> WindowEvidence:
        if not _is_aware_utc(self.start) or not _is_aware_utc(self.end):
            raise ValueError("window endpoints must be timezone-aware UTC")
        if self.start >= self.end:
            raise ValueError("window start must precede end")
        if self.trustworthy and self.observed_units is None:
            raise ValueError("trustworthy evidence requires known observed units")
        if self.complete and not self.trustworthy:
            raise ValueError("complete evidence must be trustworthy")
        return self


class ConditionResult(ContractModel):
    name: str = Field(min_length=1)
    state: Literal["pass", "fail", "unresolved"]
    reason: str = Field(min_length=1)


class ListingResult(ContractModel):
    listing: Listing
    conditions: list[ConditionResult] = Field(min_length=1)
    decision: Literal["verified_match", "rejected", "unverified"]
    windows: list[WindowEvidence] = Field(default_factory=list)

    @model_validator(mode="after")
    def validate_decision(self) -> ListingResult:
        states = {condition.state for condition in self.conditions}
        if self.decision == "verified_match" and states != {"pass"}:
            raise ValueError("verified_match requires every condition to pass")
        if self.decision == "rejected" and "fail" not in states:
            raise ValueError("rejected requires at least one failed condition")
        if (
            self.decision == "unverified"
            and states != {"unresolved"}
            and "unresolved" not in states
        ):
            raise ValueError("unverified requires unresolved conditions and no failed conditions")
        if self.decision == "unverified" and "fail" in states:
            raise ValueError("a failed condition requires rejection")
        return self


class Progress(ContractModel):
    discovered: int = Field(default=0, strict=True, ge=0, le=2_147_483_647)
    evaluated: int = Field(default=0, strict=True, ge=0, le=2_147_483_647)
    matched: int = Field(default=0, strict=True, ge=0, le=2_147_483_647)
    rejected: int = Field(default=0, strict=True, ge=0, le=2_147_483_647)
    unverified: int = Field(default=0, strict=True, ge=0, le=2_147_483_647)


class SearchHistory(ContractModel):
    """Identities seen before this search in earlier runs with identical settings."""

    product_keys: list[str] = Field(default_factory=list)
    listing_ids: list[str] = Field(default_factory=list)


class JobView(ContractModel):
    id: UUID
    state: Literal["queued", "running", "completed", "partial", "failed"]
    progress: Progress
    results: list[ListingResult] = Field(default_factory=list)
    related_offers: list[ListingResult] = Field(default_factory=list)
    search_history: SearchHistory | None = None
    budget_used: int = Field(default=0, strict=True, ge=0, le=2_147_483_647)
    truncated: bool = False
    reason_codes: list[str] = Field(default_factory=list)


class CollectionRequest(ContractModel):
    job_id: UUID
    item_id: str = Field(min_length=9, max_length=15, pattern=r"^[0-9]+$")
    windows: list[SalesWindow] = Field(min_length=1)
    window_end: datetime
    deadline: datetime
    max_requests: int = Field(strict=True, ge=1, le=2_147_483_647)

    @model_validator(mode="after")
    def validate_deadline(self) -> CollectionRequest:
        if not _is_aware_utc(self.deadline):
            raise ValueError("deadline must be timezone-aware UTC")
        if not _is_aware_utc(self.window_end):
            raise ValueError("window_end must be timezone-aware UTC")
        if self.deadline < self.window_end:
            raise ValueError("deadline cannot precede the frozen window_end")
        return self

    def window_bounds(self, days: int) -> tuple[datetime, datetime]:
        if days not in {window.days for window in self.windows}:
            raise KeyError(f"{days}-day window is not part of collection request")
        return self.window_end - timedelta(days=days), self.window_end


class CollectionResult(ContractModel):
    windows: list[WindowEvidence] = Field(default_factory=list)
    stop_reason: str = Field(min_length=1)
    requests_used: int = Field(strict=True, ge=0, le=2_147_483_647)


SCHEMA_MODELS = (
    SearchRequest,
    SalesWindow,
    Listing,
    Transaction,
    WindowEvidence,
    ConditionResult,
    ListingResult,
    Progress,
    JobView,
    CollectionRequest,
    CollectionResult,
)


def export_schema() -> dict[str, object]:
    """Return an OpenAPI 3.1 document with shared JSON Schema components."""
    components: dict[str, object] = {}

    def rewrite_refs(value: object) -> object:
        if isinstance(value, dict):
            rewritten: dict[str, object] = {}
            for key, child in value.items():
                if key == "$ref" and isinstance(child, str) and child.startswith("#/$defs/"):
                    rewritten[key] = child.replace("#/$defs/", "#/components/schemas/", 1)
                else:
                    rewritten[key] = rewrite_refs(child)
            return rewritten
        if isinstance(value, list):
            return [rewrite_refs(child) for child in value]
        return value

    for model in SCHEMA_MODELS:
        schema = model.model_json_schema()
        definitions = schema.pop("$defs", {})
        for name, definition in definitions.items():
            components[name] = rewrite_refs(definition)
        components[model.__name__] = rewrite_refs(schema)

    return {
        "openapi": "3.1.0",
        "info": {
            "title": "Hunt shared contracts",
            "version": f"{CONTRACT_VERSION}.0.0",
            "x-contract-version": CONTRACT_VERSION,
        },
        "paths": {},
        "components": {"schemas": components},
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--export", type=Path, required=True, help="Output path for OpenAPI JSON")
    arguments = parser.parse_args()
    arguments.export.parent.mkdir(parents=True, exist_ok=True)
    arguments.export.write_text(
        json.dumps(export_schema(), indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )


if __name__ == "__main__":
    main()
