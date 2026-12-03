export async function withHostedPilotStandby({ activate, verify, restore }) {
  let primaryError;
  let failed = false;
  try {
    await activate();
    return await verify();
  } catch (error) {
    failed = true;
    primaryError = error;
    throw error;
  } finally {
    try {
      await restore();
    } catch (error) {
      const cleanupError = new Error("Could not confirm hosted pilot pointer rollback", { cause: error });
      if (failed) {
        throw new AggregateError([primaryError, cleanupError], "Hosted pilot and pointer rollback failed", {
          cause: primaryError,
        });
      }
      throw cleanupError;
    }
  }
}

export async function restoreHostedPilotPrimary({ compareAndSet, readWithWriter, standby, primary }) {
  try {
    if (await compareAndSet(standby, primary) === 1) return;
  } catch (error) {
    // A lost response can leave the CAS committed. Confirm separately with the writer.
    if (await readWithWriter().catch(() => undefined) === primary.snapshot) return;
    throw error;
  }
  if (await readWithWriter() !== primary.snapshot) {
    throw new Error("Hosted pilot pointer is neither restored nor safe to overwrite");
  }
}
