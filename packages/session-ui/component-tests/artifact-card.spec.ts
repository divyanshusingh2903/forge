import { expect, sourceURL, story } from "../../stories/playwright/story"

const fixture = sourceURL(new URL("./artifact-card.fixture.tsx", import.meta.url))

story("renders created and updated cards, opens each at its version, keeps read/delete ordinary, and flips live on delete", async ({
  mount,
  page,
}) => {
  await mount("components-artifact-card--created")
  await page.evaluate(async (url) => {
    const { mountArtifactTools } = await import(url)
    mountArtifactTools()
  }, fixture)

  const root = page.getByTestId("artifact-tools-fixture")
  const cards = root.locator('[data-component="artifact-card"]')
  await expect(cards).toHaveCount(4)

  // Direct create (v1) and update (v2) cards each show their label, version and Open button.
  const directCreate = root.locator('[data-timeline-part-id="part_direct_create"] [data-component="artifact-card"]')
  const directUpdate = root.locator('[data-timeline-part-id="part_direct_update"] [data-component="artifact-card"]')
  await expect(directCreate).toContainText("Sales Report")
  await expect(directCreate).toContainText("Created")
  await expect(directCreate).toContainText("v1")
  await expect(directUpdate).toContainText("Sales Report")
  await expect(directUpdate).toContainText("Updated")
  await expect(directUpdate).toContainText("v2")

  await directCreate.getByRole("button", { name: "Open Sales Report (v1)" }).click()
  await directUpdate.getByRole("button", { name: "Open Sales Report (v2)" }).click()

  // Code Mode execute surfaces cards for both created (v1) and updated (v2) calls.
  const codemodeCards = root.locator('[data-timeline-part-id="part_codemode"] [data-component="artifact-card"]')
  await expect(codemodeCards).toHaveCount(2)
  await codemodeCards.nth(0).getByRole("button", { name: "Open Chart (v1)" }).click()
  await codemodeCards.nth(1).getByRole("button", { name: "Open Chart Revised (v2)" }).click()

  await expect(page.getByTestId("opened-log")).toHaveText(
    "art_direct@1,art_direct@2,art_codemode@1,art_codemode@2",
  )

  // A failed call renders ToolErrorCard instead of an ArtifactCard.
  const failedPart = root.locator('[data-timeline-part-id="part_failed_update"]')
  await expect(failedPart.locator('[data-component="artifact-card"]')).toHaveCount(0)
  await expect(failedPart.locator('[data-kind="tool-error-card"]')).toBeVisible()
  await expect(failedPart).toContainText("Artifact not found")
  await failedPart.getByRole("button").click()
  await expect(failedPart).toContainText("Artifact not found: art_missing")

  // artifact_read and artifact_delete stay as ordinary tool rows, never artifact cards.
  await expect(root.locator('[data-timeline-part-id="part_read"] [data-component="artifact-card"]')).toHaveCount(0)
  await expect(root.locator('[data-timeline-part-id="part_delete"] [data-component="artifact-card"]')).toHaveCount(0)

  // Deleting an artifact flips all of its cards live to Deleted and removes their Open buttons.
  await page.getByTestId("delete-direct").click()
  await expect(directCreate).toHaveAttribute("data-deleted", "")
  await expect(directCreate).toContainText("Deleted")
  await expect(directCreate.getByRole("button")).toHaveCount(0)
  await expect(directUpdate).toHaveAttribute("data-deleted", "")
  await expect(directUpdate).toContainText("Deleted")
  await expect(directUpdate.getByRole("button")).toHaveCount(0)

  // Other artifacts stay openable until deleted too.
  await expect(codemodeCards.nth(0).getByRole("button", { name: "Open Chart (v1)" })).toBeVisible()
  await page.getByTestId("delete-codemode").click()
  await expect(codemodeCards.nth(0).getByRole("button")).toHaveCount(0)
  await expect(codemodeCards.nth(1).getByRole("button")).toHaveCount(0)
  await expect(codemodeCards.nth(1)).toContainText("Deleted")
})

story("renders clearly in light and dark themes and disables transitions under reduced motion", async ({
  mount,
  page,
}) => {
  await mount("components-artifact-card--all", { globals: { theme: "light" } })
  const lightCard = page.locator('[data-component="artifact-card"]').first()
  await expect(lightCard).toBeVisible()

  const lightStyle = await lightCard.evaluate((node) => {
    const computed = getComputedStyle(node)

    return {
      background: computed.backgroundColor,
      color: getComputedStyle(node.querySelector('[data-slot="artifact-card-title"]')!).color,
    }
  })

  await page.emulateMedia({ reducedMotion: "reduce" })
  await mount("components-artifact-card--all", { globals: { theme: "dark" } })
  const darkCard = page.locator('[data-component="artifact-card"]').first()
  await expect(darkCard).toBeVisible()

  const darkStyle = await darkCard.evaluate((node) => {
    const computed = getComputedStyle(node)

    return {
      background: computed.backgroundColor,
      color: getComputedStyle(node.querySelector('[data-slot="artifact-card-title"]')!).color,
      transitionDuration: computed.transitionDuration,
    }
  })

  expect(darkStyle.background).not.toBe(lightStyle.background)
  expect(darkStyle.color).not.toBe(lightStyle.color)
  expect(darkStyle.transitionDuration).toBe("0s")
})
