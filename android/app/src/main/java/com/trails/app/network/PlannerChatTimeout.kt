package com.trails.app.network

import okhttp3.Interceptor
import okhttp3.Response
import java.util.concurrent.TimeUnit

object PlannerChatTimeout : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
        val request = chain.request()
        val timed = if (request.tag(PlannerChatTimeout::class.java) == null) chain
        else chain.withReadTimeout(65, TimeUnit.SECONDS)
        return timed.proceed(request)
    }
}
