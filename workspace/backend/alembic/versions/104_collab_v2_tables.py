"""Add M1 multi-agent collaboration V2 tables (truth, plans, work items, runs, reviews, escalations)."""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB, UUID

revision = '104'
down_revision = '103'
branch_labels = None
depends_on = None
deployment_backward_compatible = True


def upgrade():
    op.create_table(
        'project_truth_entries',
        sa.Column('id', sa.Text(), primary_key=True),
        sa.Column('workspace_id', UUID(as_uuid=False), sa.ForeignKey('workspaces.id', ondelete='CASCADE'), nullable=False),
        sa.Column('kind', sa.Text(), nullable=False),
        sa.Column('title', sa.Text(), nullable=False),
        sa.Column('content', sa.Text(), nullable=False),
        sa.Column('status', sa.Text(), nullable=False, server_default=sa.text("'active'")),
        sa.Column('version', sa.Integer(), nullable=False, server_default=sa.text('1')),
        sa.Column('supersedes_id', sa.Text(), nullable=True),
        sa.Column('source_plan_id', sa.Text(), nullable=True),
        sa.Column('source_event_id', sa.Text(), nullable=True),
        sa.Column('confirmed_by', sa.Text(), nullable=False),
        sa.Column('confirmed_at', sa.DateTime(timezone=True), nullable=False, server_default=sa.text('NOW()')),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False, server_default=sa.text('NOW()')),
        sa.Column('updated_at', sa.DateTime(timezone=True), nullable=False, server_default=sa.text('NOW()')),
    )
    op.create_index('idx_project_truth_ws_status_kind', 'project_truth_entries', ['workspace_id', 'status', 'kind'])

    op.create_table(
        'collab_plans',
        sa.Column('id', sa.Text(), primary_key=True),
        sa.Column('workspace_id', UUID(as_uuid=False), sa.ForeignKey('workspaces.id', ondelete='CASCADE'), nullable=False),
        sa.Column('channel_name', sa.Text(), nullable=False),
        sa.Column('title', sa.Text(), nullable=False),
        sa.Column('goal_text', sa.Text(), nullable=False),
        sa.Column('status', sa.Text(), nullable=False, server_default=sa.text("'draft'")),
        sa.Column('planner_agent', sa.Text(), nullable=True),
        sa.Column('rework_limit', sa.Integer(), nullable=False, server_default=sa.text('1')),
        sa.Column('max_concurrency', sa.Integer(), nullable=False, server_default=sa.text('1')),
        sa.Column('truth_snapshot_version', sa.Integer(), nullable=False, server_default=sa.text('0')),
        sa.Column('owner_email', sa.Text(), nullable=False, server_default=sa.text("'local@localhost'")),
        sa.Column('root_event_id', sa.Text(), nullable=True),
        sa.Column('final_artifact_file_id', sa.Text(), nullable=True),
        sa.Column('exported_relative_path', sa.Text(), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False, server_default=sa.text('NOW()')),
        sa.Column('updated_at', sa.DateTime(timezone=True), nullable=False, server_default=sa.text('NOW()')),
    )
    op.create_index('idx_collab_plans_ws_channel_status', 'collab_plans', ['workspace_id', 'channel_name', 'status'])

    op.create_table(
        'collab_work_items',
        sa.Column('id', sa.Text(), primary_key=True),
        sa.Column('plan_id', sa.Text(), sa.ForeignKey('collab_plans.id', ondelete='CASCADE'), nullable=False),
        sa.Column('workspace_id', UUID(as_uuid=False), sa.ForeignKey('workspaces.id', ondelete='CASCADE'), nullable=False),
        sa.Column('position', sa.Integer(), nullable=False, server_default=sa.text('0')),
        sa.Column('title', sa.Text(), nullable=False),
        sa.Column('objective', sa.Text(), nullable=False),
        sa.Column('role', sa.Text(), nullable=False, server_default=sa.text("'execute'")),
        sa.Column('depends_on', JSONB(), nullable=False, server_default=sa.text("'[]'")),
        sa.Column('executor_agent', sa.Text(), nullable=False),
        sa.Column('reviewer_agent', sa.Text(), nullable=True),
        sa.Column('owner_email', sa.Text(), nullable=False, server_default=sa.text("'local@localhost'")),
        sa.Column('input_file_ids', JSONB(), nullable=False, server_default=sa.text("'[]'")),
        sa.Column('input_paths', JSONB(), nullable=False, server_default=sa.text("'[]'")),
        sa.Column('acceptance_criteria', JSONB(), nullable=False, server_default=sa.text("'[]'")),
        sa.Column('status', sa.Text(), nullable=False, server_default=sa.text("'draft'")),
        sa.Column('rework_count', sa.Integer(), nullable=False, server_default=sa.text('0')),
        sa.Column('rework_limit', sa.Integer(), nullable=False, server_default=sa.text('1')),
        sa.Column('latest_draft_version', sa.Integer(), nullable=False, server_default=sa.text('0')),
        sa.Column('latest_draft_file_id', sa.Text(), nullable=True),
        sa.Column('latest_verdict_id', sa.Text(), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False, server_default=sa.text('NOW()')),
        sa.Column('updated_at', sa.DateTime(timezone=True), nullable=False, server_default=sa.text('NOW()')),
    )
    op.create_index('idx_collab_work_items_plan_pos', 'collab_work_items', ['plan_id', 'position'])
    op.create_index('idx_collab_work_items_ws_status', 'collab_work_items', ['workspace_id', 'status'])

    op.create_table(
        'collab_runs',
        sa.Column('id', sa.Text(), primary_key=True),
        sa.Column('plan_id', sa.Text(), sa.ForeignKey('collab_plans.id', ondelete='CASCADE'), nullable=False),
        sa.Column('work_item_id', sa.Text(), sa.ForeignKey('collab_work_items.id', ondelete='CASCADE'), nullable=True),
        sa.Column('workspace_id', UUID(as_uuid=False), sa.ForeignKey('workspaces.id', ondelete='CASCADE'), nullable=False),
        sa.Column('run_kind', sa.Text(), nullable=False),
        sa.Column('attempt', sa.Integer(), nullable=False, server_default=sa.text('1')),
        sa.Column('agent_name', sa.Text(), nullable=False),
        sa.Column('trigger_event_id', sa.Text(), nullable=True),
        sa.Column('reply_event_id', sa.Text(), nullable=True),
        sa.Column('handoff_payload', JSONB(), nullable=True),
        sa.Column('context_pack_meta', JSONB(), nullable=True),
        sa.Column('status', sa.Text(), nullable=False, server_default=sa.text("'queued'")),
        sa.Column('output_file_id', sa.Text(), nullable=True),
        sa.Column('output_version', sa.Integer(), nullable=True),
        sa.Column('summary', sa.Text(), nullable=True),
        sa.Column('assumptions', JSONB(), nullable=False, server_default=sa.text("'[]'")),
        sa.Column('truth_candidates', JSONB(), nullable=False, server_default=sa.text("'[]'")),
        sa.Column('error_message', sa.Text(), nullable=True),
        sa.Column('started_at', sa.DateTime(timezone=True), nullable=False, server_default=sa.text('NOW()')),
        sa.Column('finished_at', sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index('idx_collab_runs_plan_item_started', 'collab_runs', ['plan_id', 'work_item_id', 'started_at'])
    op.create_index('idx_collab_runs_trigger_event', 'collab_runs', ['trigger_event_id'])

    op.create_table(
        'collab_reviews',
        sa.Column('id', sa.Text(), primary_key=True),
        sa.Column('plan_id', sa.Text(), sa.ForeignKey('collab_plans.id', ondelete='CASCADE'), nullable=False),
        sa.Column('work_item_id', sa.Text(), sa.ForeignKey('collab_work_items.id', ondelete='CASCADE'), nullable=False),
        sa.Column('run_id', sa.Text(), sa.ForeignKey('collab_runs.id', ondelete='CASCADE'), nullable=False),
        sa.Column('reviewed_file_id', sa.Text(), nullable=False),
        sa.Column('reviewed_version', sa.Integer(), nullable=False),
        sa.Column('reviewer_agent', sa.Text(), nullable=False),
        sa.Column('verdict', sa.Text(), nullable=False),
        sa.Column('criteria_results', JSONB(), nullable=False, server_default=sa.text("'[]'")),
        sa.Column('blocking_issues', JSONB(), nullable=False, server_default=sa.text("'[]'")),
        sa.Column('non_blocking_suggestions', JSONB(), nullable=False, server_default=sa.text("'[]'")),
        sa.Column('conflict_points', JSONB(), nullable=False, server_default=sa.text("'[]'")),
        sa.Column('is_stale', sa.Boolean(), nullable=False, server_default=sa.text('FALSE')),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False, server_default=sa.text('NOW()')),
    )
    op.create_index('idx_collab_reviews_work_item', 'collab_reviews', ['work_item_id', 'created_at'])

    op.create_table(
        'collab_escalations',
        sa.Column('id', sa.Text(), primary_key=True),
        sa.Column('workspace_id', UUID(as_uuid=False), sa.ForeignKey('workspaces.id', ondelete='CASCADE'), nullable=False),
        sa.Column('plan_id', sa.Text(), sa.ForeignKey('collab_plans.id', ondelete='CASCADE'), nullable=False),
        sa.Column('work_item_id', sa.Text(), sa.ForeignKey('collab_work_items.id', ondelete='SET NULL'), nullable=True),
        sa.Column('run_id', sa.Text(), sa.ForeignKey('collab_runs.id', ondelete='SET NULL'), nullable=True),
        sa.Column('kind', sa.Text(), nullable=False),
        sa.Column('status', sa.Text(), nullable=False, server_default=sa.text("'open'")),
        sa.Column('title', sa.Text(), nullable=False),
        sa.Column('summary', sa.Text(), nullable=False),
        sa.Column('positions', JSONB(), nullable=False, server_default=sa.text("'[]'")),
        sa.Column('options', JSONB(), nullable=False, server_default=sa.text("'[]'")),
        sa.Column('resolution', JSONB(), nullable=True),
        sa.Column('resolved_by', sa.Text(), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False, server_default=sa.text('NOW()')),
        sa.Column('resolved_at', sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index('idx_collab_escalations_ws_status', 'collab_escalations', ['workspace_id', 'status', 'created_at'])


def downgrade():
    op.drop_index('idx_collab_escalations_ws_status', table_name='collab_escalations')
    op.drop_table('collab_escalations')
    op.drop_index('idx_collab_reviews_work_item', table_name='collab_reviews')
    op.drop_table('collab_reviews')
    op.drop_index('idx_collab_runs_trigger_event', table_name='collab_runs')
    op.drop_index('idx_collab_runs_plan_item_started', table_name='collab_runs')
    op.drop_table('collab_runs')
    op.drop_index('idx_collab_work_items_ws_status', table_name='collab_work_items')
    op.drop_index('idx_collab_work_items_plan_pos', table_name='collab_work_items')
    op.drop_table('collab_work_items')
    op.drop_index('idx_collab_plans_ws_channel_status', table_name='collab_plans')
    op.drop_table('collab_plans')
    op.drop_index('idx_project_truth_ws_status_kind', table_name='project_truth_entries')
    op.drop_table('project_truth_entries')
