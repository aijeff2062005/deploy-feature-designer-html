import asyncio
from types import SimpleNamespace
from uuid import uuid4

from app.models import RunStage, RunStatus
from app.workflow.service import RunService


def test_cancel_keeps_a_completed_run_completed():
    run_id = uuid4()
    run = SimpleNamespace(
        id=run_id,
        revision=1,
        status=RunStatus.COMPLETED,
        stage=RunStage.FINISHED,
    )

    class Store:
        async def get_run(self, _run_id):
            return run

    class Events:
        def __init__(self):
            self.records = []

        async def emit(self, *record):
            self.records.append(record)

    service = RunService.__new__(RunService)
    service.store = Store()
    service.events = Events()
    service.tasks = {}

    asyncio.run(service.cancel(run_id))

    assert run.status == RunStatus.COMPLETED
    assert not any(record[2] == "run.cancelled" for record in service.events.records)
    assert any(record[2] == "debug.decision" for record in service.events.records)
