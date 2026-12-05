package com.trails.app.ui.plannerchat

import android.content.Context
import androidx.lifecycle.SavedStateHandle
import com.trails.app.R
import com.trails.app.auth.AuthRepository
import com.trails.app.network.TrailsApiService
import com.trails.app.network.dto.PlannerChatPage
import com.trails.app.sync.SyncScheduler
import io.mockk.coEvery
import io.mockk.every
import io.mockk.mockk
import java.io.IOException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import kotlinx.serialization.json.JsonObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test
import retrofit2.Response

@OptIn(ExperimentalCoroutinesApi::class)
class PlannerChatViewModelTest {
    private val dispatcher = StandardTestDispatcher()
    private val api = mockk<TrailsApiService>()
    private val drafts = PlannerDrafts()

    @Before fun setUp() = Dispatchers.setMain(dispatcher)
    @After fun tearDown() = Dispatchers.resetMain()

    private fun viewModel() = PlannerChatViewModel(
        SavedStateHandle(mapOf("tripId" to "trip")),
        mockk<AuthRepository> { every { username } returns flowOf("Karl") },
        mockk<Context>(), api, mockk<SyncScheduler>(relaxed = true), drafts,
    )

    @Test fun `slow send appears immediately and uses the same ID as the server echo`() = runTest(dispatcher) {
        coEvery { api.plannerChat("trip", any(), any()) } returns PlannerChatPage(emptyList(), enabled = true)
        val completion = CompletableDeferred<Response<JsonObject>>()
        coEvery { api.postPlannerChat("trip", any(), any()) } coAnswers { completion.await() }
        val model = viewModel()
        runCurrent()
        model.refresh()
        model.draft("Schedule the market")
        model.send()
        val outgoing = checkNotNull(model.state.value.outgoing)
        assertEquals("Schedule the market", outgoing.body)
        assertEquals("Schedule the market", drafts.read("trip", "Karl"))

        val echo = outgoing.copy(status = "APPLYING")
        coEvery { api.plannerChat("trip", any(), any()) } returns PlannerChatPage(listOf(echo), enabled = true)
        model.refresh()
        assertEquals(outgoing.id, model.state.value.messages.single().id)
        assertEquals("", drafts.read("trip", "Karl"))
        coEvery { api.plannerChat("trip", any(), any()) } returns PlannerChatPage(listOf(outgoing), enabled = true)
        completion.complete(Response.success(JsonObject(emptyMap())))
        runCurrent()
        assertEquals(listOf(outgoing), model.state.value.messages)
        assertNull(model.state.value.outgoing)
        assertEquals("", model.state.value.draft)
    }

    @Test fun `connection loss keeps an unacknowledged draft and clears an acknowledged one`() = runTest(dispatcher) {
        coEvery { api.plannerChat("trip", any(), any()) } returns PlannerChatPage(emptyList(), enabled = true)
        coEvery { api.postPlannerChat("trip", any(), any()) } throws IOException("connection lost")
        val model = viewModel()
        runCurrent()
        model.refresh()
        model.draft("Schedule the market")
        model.send()
        val attempt = checkNotNull(model.state.value.outgoing)
        runCurrent()
        assertEquals("Schedule the market", model.state.value.draft)
        assertNotNull(model.state.value.error)
        assertNull(model.state.value.outgoing)

        model.send()
        val echo = checkNotNull(model.state.value.outgoing).copy(status = "APPLYING")
        assertEquals(attempt.id, echo.id)
        coEvery { api.plannerChat("trip", any(), any()) } returns PlannerChatPage(listOf(echo), enabled = true)
        runCurrent()
        assertEquals(listOf(echo), model.state.value.messages)
        assertEquals("", drafts.read("trip", "Karl"))
        assertNull(model.state.value.error)
        assertNull(model.state.value.outgoing)
    }

    @Test fun `returning to chat matches a delayed echo against the original draft`() = runTest(dispatcher) {
        coEvery { api.plannerChat("trip", any(), any()) } returns PlannerChatPage(emptyList(), enabled = true)
        coEvery { api.postPlannerChat("trip", any(), any()) } throws IOException("connection lost")
        val original = viewModel()
        runCurrent()
        original.refresh()
        original.draft("Schedule the market")
        original.send()
        val echo = checkNotNull(original.state.value.outgoing)
        runCurrent()
        assertEquals("Schedule the market", drafts.read("trip", "Karl"))

        val reopened = viewModel()
        runCurrent()
        assertEquals("Schedule the market", reopened.state.value.draft)
        coEvery { api.plannerChat("trip", any(), any()) } returns PlannerChatPage(listOf(echo), enabled = true)
        reopened.refresh()
        assertEquals(listOf(echo), reopened.state.value.messages)
        assertEquals("", reopened.state.value.draft)
        assertNull(drafts.pending("trip", "Karl"))
    }

}
