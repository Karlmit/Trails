package com.trails.app.network

import com.trails.app.network.dto.ActivityEntryRequest
import com.trails.app.network.dto.AttachmentDto
import com.trails.app.network.dto.AttachmentUrlRequest
import com.trails.app.network.dto.BlogPostRequest
import com.trails.app.network.dto.BlogViewStatsDto
import com.trails.app.network.dto.TripBlogStatisticsDto
import com.trails.app.network.dto.ChecklistDto
import com.trails.app.network.dto.ChecklistItemDto
import com.trails.app.network.dto.ChecklistItemPatchRequest
import com.trails.app.network.dto.ChecklistItemRequest
import com.trails.app.network.dto.ChecklistRequest
import com.trails.app.network.dto.ChecklistUpdateRequest
import com.trails.app.network.dto.IdeaDto
import com.trails.app.network.dto.IdeaRequest
import com.trails.app.network.dto.ImportantInfoDto
import com.trails.app.network.dto.ImportantInfoRequest
import com.trails.app.network.dto.LinkDto
import com.trails.app.network.dto.LinkRequest
import com.trails.app.network.dto.LoginRequest
import com.trails.app.network.dto.LoginResponse
import com.trails.app.network.dto.MoveDirectionRequest
import com.trails.app.network.dto.NoteEntryRequest
import com.trails.app.network.dto.PlannerChatPage
import com.trails.app.network.dto.PlannerChatRequest
import com.trails.app.network.dto.PhotoDto
import com.trails.app.network.dto.BlogPhotoUploadDto
import com.trails.app.network.dto.PhotoUrlRequest
import com.trails.app.network.dto.SectionDto
import com.trails.app.network.dto.SectionRequest
import com.trails.app.network.dto.StayEntryRequest
import com.trails.app.network.dto.TagDto
import com.trails.app.network.dto.TagRequest
import com.trails.app.network.dto.TimelineEntryDto
import com.trails.app.network.dto.TransportEntryRequest
import com.trails.app.network.dto.TripDto
import com.trails.app.network.dto.TripRequest
import kotlinx.serialization.json.JsonObject
import okhttp3.MultipartBody
import okhttp3.RequestBody
import okhttp3.ResponseBody
import retrofit2.Response
import retrofit2.http.Body
import retrofit2.http.DELETE
import retrofit2.http.GET
import retrofit2.http.Header
import retrofit2.http.Multipart
import retrofit2.http.PATCH
import retrofit2.http.POST
import retrofit2.http.PUT
import retrofit2.http.Part
import retrofit2.http.Path
import retrofit2.http.Query
import retrofit2.http.Streaming
import retrofit2.http.Tag

// One interface per the Trails API v1 contract -- every resource this app's
// screens need, both read and write. Every write call requires connectivity
// (this app is offline-*read*-only); ViewModels surface a clear error if one
// fails, never silently queuing it for later.
interface TrailsApiService {

    @POST("api/v1/auth")
    suspend fun login(@Body body: LoginRequest): LoginResponse

    // 204 No Content on success -- ResponseBody (not a deserialized type)
    // avoids asking the JSON converter to decode an empty body.
    @DELETE("api/v1/auth")
    suspend fun logout(): Response<ResponseBody>

    @GET("api/v1/trips")
    suspend fun listTrips(): List<TripDto>

    @GET("api/v1/trips/{id}/planner-chat")
    suspend fun plannerChat(
        @Path("id") id: String,
        @Query("before") before: String? = null,
        @Query("watch") watch: String? = null,
    ): PlannerChatPage

    @POST("api/v1/trips/{id}/planner-chat")
    suspend fun postPlannerChat(
        @Path("id") id: String,
        @Body body: PlannerChatRequest,
        @Tag timeout: PlannerChatTimeout,
    ): Response<JsonObject>

    @Multipart
    @POST("api/v1/trips/{id}/planner-chat")
    suspend fun postPlannerChatFiles(
        @Path("id") tripId: String,
        @Part("id") id: RequestBody,
        @Part("text") text: RequestBody,
        @Part files: List<MultipartBody.Part>,
        @Tag timeout: PlannerChatTimeout,
    ): Response<JsonObject>

    @Streaming
    @GET("api/v1/trips/{id}/planner-chat/files/{attachmentId}")
    suspend fun plannerChatFile(
        @Path("id") tripId: String,
        @Path("attachmentId") attachmentId: String,
    ): ResponseBody

    @POST("api/v1/trips")
    suspend fun createTrip(@Body body: TripRequest): TripDto

    @PATCH("api/v1/trips/{id}")
    suspend fun updateTrip(@Path("id") id: String, @Body body: TripRequest): TripDto

    @DELETE("api/v1/trips/{id}")
    suspend fun deleteTrip(@Path("id") id: String): Response<ResponseBody>

    @GET("api/v1/sections")
    suspend fun listSections(@Query("tripId") tripId: String): List<SectionDto>

    @POST("api/v1/sections")
    suspend fun createSection(@Body body: SectionRequest): SectionDto

    @PATCH("api/v1/sections/{id}")
    suspend fun updateSection(@Path("id") id: String, @Body body: SectionRequest): SectionDto

    @DELETE("api/v1/sections/{id}")
    suspend fun deleteSection(@Path("id") id: String): Response<ResponseBody>

    @GET("api/v1/timeline-entries")
    suspend fun listTimelineEntries(@Query("tripId") tripId: String): List<TimelineEntryDto>

    @POST("api/v1/timeline-entries")
    suspend fun createNoteEntry(@Body body: NoteEntryRequest): TimelineEntryDto

    @POST("api/v1/timeline-entries")
    suspend fun createStayEntry(@Body body: StayEntryRequest): TimelineEntryDto

    @POST("api/v1/timeline-entries")
    suspend fun createTransportEntry(@Body body: TransportEntryRequest): TimelineEntryDto

    @POST("api/v1/timeline-entries")
    suspend fun createActivityEntry(@Body body: ActivityEntryRequest): TimelineEntryDto

    // One shared PATCH for every entryType -- the server's per-entryType
    // schemas are each `.partial()` (see WriteRequests.kt's header comment),
    // so a caller only ever needs to send the fields it actually changed;
    // there's no need for 4 separate full-body-shaped update methods the
    // way create needs (see TimelineRepository.updateTimelineEntry /
    // EntryEditViewModel's diffFields usage).
    @PATCH("api/v1/timeline-entries/{id}")
    suspend fun updateTimelineEntry(@Path("id") id: String, @Body body: JsonObject): TimelineEntryDto

    @DELETE("api/v1/timeline-entries/{id}")
    suspend fun deleteTimelineEntry(@Path("id") id: String): Response<ResponseBody>

    @POST("api/v1/timeline-entries")
    suspend fun createBlogPost(@Body body: BlogPostRequest): TimelineEntryDto

    @PATCH("api/v1/timeline-entries/{id}")
    suspend fun updateBlogPost(@Path("id") id: String, @Body body: BlogPostRequest): TimelineEntryDto

    @GET("api/v1/trips/{id}/blog-statistics")
    suspend fun getTripBlogStatistics(@Path("id") id: String): TripBlogStatisticsDto

    @POST("api/v1/timeline-entries/{id}/views")
    suspend fun recordBlogView(@Path("id") id: String)

    @GET("api/v1/timeline-entries/{id}/views")
    suspend fun getBlogViewStats(@Path("id") id: String): BlogViewStatsDto

    @PUT("api/v1/timeline-entries/{id}/publish")
    suspend fun publishBlogPost(
        @Path("id") id: String,
        @Tag timeout: BlogPublishTimeout,
        @Query("resume") resume: Boolean = true,
    ): TimelineEntryDto

    @DELETE("api/v1/timeline-entries/{id}/publish")
    suspend fun unpublishBlogPost(@Path("id") id: String): Response<ResponseBody>

    @GET("api/v1/checklists")
    suspend fun listChecklists(@Query("tripId") tripId: String): List<ChecklistDto>

    @POST("api/v1/checklists")
    suspend fun createChecklist(@Body body: ChecklistRequest): ChecklistDto

    @PATCH("api/v1/checklists/{id}")
    suspend fun updateChecklist(@Path("id") id: String, @Body body: ChecklistUpdateRequest): ChecklistDto

    @DELETE("api/v1/checklists/{id}")
    suspend fun deleteChecklist(@Path("id") id: String): Response<ResponseBody>

    @POST("api/v1/checklist-items")
    suspend fun createChecklistItem(@Body body: ChecklistItemRequest): ChecklistItemDto

    @PATCH("api/v1/checklist-items/{id}")
    suspend fun patchChecklistItem(@Path("id") id: String, @Body body: ChecklistItemPatchRequest): ChecklistItemDto

    @DELETE("api/v1/checklist-items/{id}")
    suspend fun deleteChecklistItem(@Path("id") id: String): Response<ResponseBody>

    @GET("api/v1/important-info")
    suspend fun listImportantInfo(@Query("tripId") tripId: String): List<ImportantInfoDto>

    @POST("api/v1/important-info")
    suspend fun createImportantInfo(@Body body: ImportantInfoRequest): ImportantInfoDto

    // Partial JsonObject body -- see updateTimelineEntry's comment above.
    @PATCH("api/v1/important-info/{id}")
    suspend fun updateImportantInfo(@Path("id") id: String, @Body body: JsonObject): ImportantInfoDto

    @DELETE("api/v1/important-info/{id}")
    suspend fun deleteImportantInfo(@Path("id") id: String): Response<ResponseBody>

    // User-requested manual reordering.
    @PUT("api/v1/important-info/{id}/move")
    suspend fun moveImportantInfo(@Path("id") id: String, @Body body: MoveDirectionRequest): ImportantInfoDto

    @GET("api/v1/ideas")
    suspend fun listIdeas(@Query("tripId") tripId: String): List<IdeaDto>

    @POST("api/v1/ideas")
    suspend fun createIdea(@Body body: IdeaRequest): IdeaDto

    // Partial JsonObject body -- see updateTimelineEntry's comment above.
    @PATCH("api/v1/ideas/{id}")
    suspend fun updateIdea(@Path("id") id: String, @Body body: JsonObject): IdeaDto

    @DELETE("api/v1/ideas/{id}")
    suspend fun deleteIdea(@Path("id") id: String): Response<ResponseBody>

    @POST("api/v1/ideas/{id}/publish")
    suspend fun convertIdea(@Path("id") id: String, @Body body: JsonObject): TimelineEntryDto

    // The reverse: converts an ACTIVITY Entry into an Idea server-side. body
    // reuses IdeaRequest (same shape ideaCreateSchema accepts) -- tripId is
    // ignored server-side (always the Entry's own Trip), sent anyway only
    // because IdeaRequest requires it.
    @POST("api/v1/timeline-entries/{id}/convert-to-idea")
    suspend fun convertEntryToIdea(@Path("id") id: String, @Body body: IdeaRequest): IdeaDto

    @GET("api/v1/attachments")
    suspend fun listAttachments(@Query("tripId") tripId: String): List<AttachmentDto>

    @Multipart
    @POST("api/v1/attachments")
    suspend fun uploadAttachment(
        @Part("ownerType") ownerType: okhttp3.RequestBody,
        @Part("ownerId") ownerId: okhttp3.RequestBody,
        @Part file: MultipartBody.Part,
    ): AttachmentDto

    // URL import -- same path as uploadAttachment above; the server picks the
    // intake shape from Content-Type (see PhotoUrlRequest's own doc comment).
    @POST("api/v1/attachments")
    suspend fun importAttachmentFromUrl(@Body body: AttachmentUrlRequest): AttachmentDto

    @DELETE("api/v1/attachments/{id}")
    suspend fun deleteAttachment(@Path("id") id: String): Response<ResponseBody>

    @Streaming
    @GET("api/v1/attachments/{id}/file")
    suspend fun downloadAttachment(@Path("id") id: String): Response<ResponseBody>

    @GET("api/v1/photos")
    suspend fun listPhotos(@Query("tripId") tripId: String): List<PhotoDto>

    @GET("api/v1/photos")
    suspend fun listPhotosForOwner(@Query("ownerType") ownerType: String, @Query("ownerId") ownerId: String): List<PhotoDto>

    @Multipart
    @POST("api/v1/photos")
    suspend fun uploadPhoto(
        @Part("ownerType") ownerType: okhttp3.RequestBody,
        @Part("ownerId") ownerId: okhttp3.RequestBody,
        @Part file: MultipartBody.Part,
        @Part("isPrivate") isPrivate: okhttp3.RequestBody? = null,
        @Tag timeout: BlogPublishTimeout? = null,
    ): PhotoDto

    // URL import -- same path as uploadPhoto above; the server picks the
    // intake shape from Content-Type (see PhotoUrlRequest's own doc comment).
    @POST("api/v1/photos")
    suspend fun importPhotoFromUrl(@Body body: PhotoUrlRequest): PhotoDto

    @GET("api/v1/blog-photo-uploads/{entryId}/{uploadId}")
    suspend fun blogPhotoUploadStatus(
        @Path("entryId") entryId: String,
        @Path("uploadId") uploadId: String,
        @Header("X-Photo-Name") filename: String,
        @Header("X-Photo-Mime") mimeType: String,
        @Query("size") size: Long,
        @Header("X-Photo-Sha256") sha256: String,
        @Tag timeout: BlogPublishTimeout,
    ): BlogPhotoUploadDto

    @PUT("api/v1/blog-photo-uploads/{entryId}/{uploadId}")
    suspend fun uploadBlogPhotoPart(
        @Path("entryId") entryId: String,
        @Path("uploadId") uploadId: String,
        @Header("X-Photo-Name") filename: String,
        @Header("X-Photo-Mime") mimeType: String,
        @Query("size") size: Long,
        @Header("X-Photo-Sha256") sha256: String,
        @Query("part") part: Int,
        @Body body: okhttp3.RequestBody,
        @Tag timeout: BlogPublishTimeout,
    ): BlogPhotoUploadDto

    @DELETE("api/v1/photos/{id}")
    suspend fun deletePhoto(@Path("id") id: String): Response<ResponseBody>

    @PUT("api/v1/photos/{id}/primary")
    suspend fun markPhotoPrimary(@Path("id") id: String): PhotoDto

    @Streaming
    @GET("api/v1/photos/{id}/file")
    suspend fun downloadPhoto(@Path("id") id: String): Response<ResponseBody>

    @GET("api/v1/links")
    suspend fun listLinks(@Query("ownerType") ownerType: String, @Query("ownerId") ownerId: String): List<LinkDto>

    @POST("api/v1/links")
    suspend fun createLink(@Body body: LinkRequest): LinkDto

    @DELETE("api/v1/links/{id}")
    suspend fun deleteLink(@Path("id") id: String): Response<ResponseBody>

    @GET("api/v1/tags")
    suspend fun listTags(@Query("ownerType") ownerType: String, @Query("ownerId") ownerId: String): List<TagDto>

    @POST("api/v1/tags")
    suspend fun createTag(@Body body: TagRequest): TagDto

    @DELETE("api/v1/tags/{id}")
    suspend fun deleteTag(@Path("id") id: String): Response<ResponseBody>
}
