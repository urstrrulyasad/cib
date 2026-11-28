# CIB identity library - compile/static slice

Module: `D:\Projects\CIB\latest product\backend\identity-service`.
Status: source implemented; offline compilation blocked by missing pinned dependencies.

This is a library, not an enabled identity server. It has no main class, endpoint, default user,
issuer, datasource, JDBC driver, JPA, Flyway, migration, key generation or startup hook. The BFF
does not depend on it. Configuration requires the explicit identity-components profile; even
when imported it creates only a password encoder and the disabled IdentityService boundary.

Registration, login, MFA verification and token issuance all reject calls unconditionally.
The password encoder is not called by any operation. There are no dummy credentials, accepted
challenges or issued tokens. UUID snapshots and read interfaces reserve future JDBC ownership;
they do not supply a database adapter or transactional implementation.
No service method was executed in this pass; no database connection was attempted.

See `D:\Projects\CIB\latest product\docs\PHASE-3-IMPLEMENTATION-PLAN.md` for the exact build
command, verification results, deviations from the original invalid snippets and outstanding gates.
See `D:\Projects\CIB\latest product\docs\PHASE-3-IDENTITY-PERSISTENCE.md` for schema handover.

The file-only inspection at
`D:\Projects\CIB\latest product\backend\identity-service\Inspect-Identity.ps1` checks source
boundaries. Its optional IncludePackage flag additionally requires a successfully built plain JAR;
it must not be used to imply compilation succeeded when dependency resolution failed.
