"""The long-lived HTTP process that owns the loaded models.

Deliberately empty of re-exports. `rhythm.profile_cache` imports
`rhythm.service.wire` for the shapes it stores, and a convenience import of
`app` here would drag FastAPI - and eventually torch - into that path for no
reason. Import the module you actually want.
"""
