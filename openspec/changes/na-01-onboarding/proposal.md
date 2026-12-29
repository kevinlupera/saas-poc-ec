# Proposal

## Why

NA-01 (issue #18, `docs/historias-de-usuario-2.md` §4): an owner signs up with email or Google and picks their type of business, so they start from a configuration that already makes sense. Today sign-up creates no organization, so a new user has no business and nothing to configure; only platform staff can create one (SA-05).

## What Changes

- After signing up (email or Google), a user without a business is asked for its name and type, and becomes its owner.
- The chosen template (SA-13) preloads the business's **own** terminology, sample services, custom fields and policies.
- The owner can switch to another template until the business gets its first booking; afterwards the switch is refused.
- The web stops treating the authenticated return as the end of registration: it leads a user without a business to onboarding.
- Each new endpoint ships with an MCP tool and OpenAPI docs, as the API contract requires.

Out of scope: the four-step assistant and public link (NA-02), regional settings (NA-03), branding (NA-04), editing terminology (NA-05), service management (NA-06), choosing or paying for a plan.

## Capabilities

### New Capabilities
- `business/onboarding`: self-service creation of a business from a type, the configuration it starts with, and changing the type before the first booking.

### Modified Capabilities
- `identity/user-auth`: registration that ends in a session no longer forbids asking for business data; a user without a business continues to onboarding.

## Impact

- `packages/core`: onboarding use cases and port. `packages/db`: a migration for the business's own configuration, with tenant isolation and suspension guards. `packages/shared`: request and response contracts.
- `apps/api`: routes, MCP tools, container wiring. `apps/web`: onboarding screen and post-login routing.
- Assisted creation (SA-05) copies the same configuration, so both paths give the same result.
- Known gap in `AGENTS.md` ("there is no onboarding yet") is closed and must be updated.
