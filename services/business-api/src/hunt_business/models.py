"""Relational storage models for durable jobs and collected evidence."""

from __future__ import annotations

from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import UUID as PGUUID
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


class Base(DeclarativeBase):
    pass


class JobRow(Base):
    __tablename__ = "jobs"
    __table_args__ = (
        CheckConstraint("budget_used >= 0", name="ck_jobs_budget_nonnegative"),
        CheckConstraint(
            "discovered >= 0 AND evaluated >= 0 AND matched >= 0 AND rejected >= 0 AND unverified >= 0",
            name="ck_jobs_progress_nonnegative",
        ),
        UniqueConstraint("idempotency_key", name="uq_jobs_idempotency_key"),
        Index("ix_jobs_account_request", "account_id", "request_hash"),
        Index("ix_jobs_retention", "state", "updated_at"),
    )

    id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), primary_key=True)
    runner: Mapped[str] = mapped_column(String(8), nullable=False, server_default="python")
    account_id: Mapped[str | None] = mapped_column(String(64))
    idempotency_key: Mapped[str] = mapped_column(String(200), nullable=False)
    request_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    request_json: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    window_end: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    deadline_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    discovery_complete: Mapped[bool] = mapped_column(nullable=False, server_default=text("false"))
    last_recovery_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    state: Mapped[str] = mapped_column(String(16), nullable=False, server_default="queued")
    discovered: Mapped[int] = mapped_column(Integer, nullable=False, server_default="0")
    evaluated: Mapped[int] = mapped_column(Integer, nullable=False, server_default="0")
    matched: Mapped[int] = mapped_column(Integer, nullable=False, server_default="0")
    rejected: Mapped[int] = mapped_column(Integer, nullable=False, server_default="0")
    unverified: Mapped[int] = mapped_column(Integer, nullable=False, server_default="0")
    budget_used: Mapped[int] = mapped_column(Integer, nullable=False, server_default="0")
    truncated: Mapped[bool] = mapped_column(nullable=False, server_default=text("false"))
    reason_codes: Mapped[list[str]] = mapped_column(
        JSONB, nullable=False, server_default=text("'[]'::jsonb")
    )
    lease_owner: Mapped[str | None] = mapped_column(String(200))
    lease_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )


class JobResultRow(Base):
    __tablename__ = "job_results"

    job_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True), ForeignKey("jobs.id", ondelete="CASCADE"), primary_key=True
    )
    item_id: Mapped[str] = mapped_column(String(15), primary_key=True)
    result_json: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )


class JobCandidateRow(Base):
    __tablename__ = "job_candidates"

    job_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True), ForeignKey("jobs.id", ondelete="CASCADE"), primary_key=True
    )
    item_id: Mapped[str] = mapped_column(String(15), primary_key=True)
    discovery_index: Mapped[int] = mapped_column(Integer, nullable=False)
    listing_json: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)


class OutboxRow(Base):
    __tablename__ = "outbox"

    job_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True), ForeignKey("jobs.id", ondelete="CASCADE"), primary_key=True
    )
    attempts: Mapped[int] = mapped_column(Integer, nullable=False, server_default="0")
    last_error: Mapped[str | None] = mapped_column(String(64))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    dispatched_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class SourceTransactionRow(Base):
    __tablename__ = "source_transactions"
    __table_args__ = (
        CheckConstraint("quantity >= 1", name="ck_transactions_quantity_positive"),
        Index(
            "uq_transactions_job_source_id",
            "job_id",
            "source_id",
            unique=True,
            postgresql_where=text("source_id IS NOT NULL"),
        ),
    )

    id: Mapped[UUID] = mapped_column(PGUUID(as_uuid=True), primary_key=True)
    job_id: Mapped[UUID] = mapped_column(
        PGUUID(as_uuid=True), ForeignKey("jobs.id", ondelete="CASCADE"), nullable=False
    )
    source_id: Mapped[str | None] = mapped_column(String(200))
    item_id: Mapped[str] = mapped_column(String(15), nullable=False)
    occurred_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    quantity: Mapped[int] = mapped_column(Integer, nullable=False)
    transaction_json: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    conflicted: Mapped[bool] = mapped_column(nullable=False, server_default=text("false"))
    conflicting_observations: Mapped[list[dict[str, Any]]] = mapped_column(
        JSONB, nullable=False, server_default=text("'[]'::jsonb")
    )


class MarketplaceOfferRow(Base):
    __tablename__ = "marketplace_offers"
    __table_args__ = (
        Index("ix_marketplace_offers_product", "marketplace", "product_key", "observed_at"),
        Index("ix_marketplace_offers_retention", "observed_at"),
    )

    marketplace: Mapped[str] = mapped_column(String(32), primary_key=True)
    item_id: Mapped[str] = mapped_column(String(15), primary_key=True)
    product_key: Mapped[str | None] = mapped_column(String(32))
    destination_zip: Mapped[str] = mapped_column(String(20), nullable=False)
    listing_json: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    observed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
