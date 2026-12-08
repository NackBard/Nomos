import asyncio
import time

shared_state = []


async def blocking_async():
    time.sleep(1)
    await asyncio.sleep(0)


async def fire_and_forget():
    asyncio.create_task(asyncio.sleep(1))


async def sequential_loop(items):
    for item in items:
        await asyncio.sleep(item)
