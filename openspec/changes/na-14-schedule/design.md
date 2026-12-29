# Design

## Decisions

- **Replace the whole week** (`PUT`), not single blocks: the rules (overlap, containment) are about the week, and a repeated request changes nothing.
- **Refuse, never cut.** Shrinking the opening hours under a professional's hours is refused with the list of who is outside. Alternative: cut their hours; rejected, it changes someone's shift without anybody noticing.
- **The rule is checked under the business's lock**, the organization row FOR NO KEY UPDATE that team changes take, so two concurrent changes cannot break it. Alternative: a Postgres trigger; rejected for now, as a break could not cause a wrong booking: the engine only offers the intersection of both weeks.
- **Archived professionals do not block** a change of opening hours, since nobody can edit them. Their hours that no longer fit are deleted, so they come back without hours rather than outside.
- **Touching blocks are joined** when saved: the engine looks for a slot inside one block, so 9:00-13:00 plus 13:00-19:00 would offer nothing across 13:00.
- **Opening hours create the first location** when there is none, as the first professional does (NA-13), so the hours can be set before inviting anyone (NA-02 needs that order).
- **Endpoints and tools.** `GET /api/tenants/{tenantId}/schedule` (`get_schedule`), `PUT` on the same path (`set_opening_hours`), `PUT /api/tenants/{tenantId}/professionals/{professionalId}/schedule` (`set_professional_hours`). Refusals are 409 with `outside_opening_hours` or `professionals_outside`.

## Risks / Trade-offs

- [Closing a day takes two steps when professionals work it] → Accepted: the error says whose hours to change.
- [Appointments already booked may end outside the new hours] → They stay; NA-15 adds the warning.
- [A shift past midnight needs two blocks, one per day] → Accepted; the engine offers no slot across midnight.
