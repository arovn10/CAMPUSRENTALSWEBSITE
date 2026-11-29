import { NextRequest, NextResponse } from 'next/server';
import { query, queryOne } from '@/lib/db';
import { requireAuth } from '@/lib/auth';

// Prisma talks to Accelerate over fetch; keep Next's data cache out of it so
// route handlers never serve stale DB reads.
export const fetchCache = 'force-no-store'
export const dynamic = 'force-dynamic'

// GET /api/investors/crm/pipelines - Fetch all pipelines
export async function GET(request: NextRequest) {
  try {
    const user = await requireAuth(request);
    if (!user) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
    }

    if (!user) {
      return NextResponse.json(
        { error: 'Authentication required' },
        { status: 401 }
      );
    }
    
    // Only admins and managers can access CRM
    if (user.role !== 'ADMIN' && user.role !== 'MANAGER') {
      return NextResponse.json(
        { error: 'Unauthorized' },
        { status: 403 }
      );
    }

    // Fetch pipelines with stages
    const pipelinesQuery = `
      SELECT 
        p.id,
        p.name,
        p.description,
        p."isDefault",
        p."createdAt",
        p."updatedAt",
        COALESCE(
          jsonb_agg(
            jsonb_build_object(
              'id', s.id,
              'stageId', s.id,
              'name', s.name,
              'order', s."order",
              'color', s.color,
              'pipelineId', s."pipelineId",
              'createdAt', s."createdAt",
              'updatedAt', s."updatedAt"
            ) ORDER BY s."order" ASC
          ) FILTER (WHERE s.id IS NOT NULL),
          '[]'::jsonb
        ) as stages,
        (SELECT COUNT(*) FROM deals WHERE "pipelineId" = p.id) as _count
      FROM deal_pipelines p
      LEFT JOIN deal_pipeline_stages s ON p.id = s."pipelineId"
      GROUP BY p.id, p.name, p.description, p."isDefault", p."createdAt", p."updatedAt"
      ORDER BY p."isDefault" DESC, p."createdAt" ASC
    `;

    const pipelines = await query(pipelinesQuery);

    // Transform to match expected format
    const transformedPipelines = pipelines.map((pipeline: any) => ({
      ...pipeline,
      stages: pipeline.stages || [],
      _count: {
        deals: parseInt(pipeline._count) || 0,
      },
    }));

    return NextResponse.json(transformedPipelines);
  } catch (error: any) {
    console.error('Error fetching pipelines:', error);
    return NextResponse.json(
      { error: 'Failed to fetch pipelines', details: error.message },
      { status: 500 }
    );
  }
}

// POST /api/investors/crm/pipelines - Create a new pipeline
export async function POST(request: NextRequest) {
  try {
    const user = await requireAuth(request);
    if (!user) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
    }

    // Only admins and managers can create pipelines
    if (user.role !== 'ADMIN' && user.role !== 'MANAGER') {
      return NextResponse.json(
        { error: 'Unauthorized' },
        { status: 403 }
      );
    }

    const body = await request.json();
    const { name, description, isDefault, stages } = body;

    if (!name) {
      return NextResponse.json(
        { error: 'Pipeline name is required' },
        { status: 400 }
      );
    }

    // If this is set as default, unset other defaults
    if (isDefault) {
      await query(
        'UPDATE deal_pipelines SET "isDefault" = false WHERE "isDefault" = true'
      );
    }

    // Check if createdBy column exists
    const columnExists = await queryOne<{ exists: boolean }>(`
      SELECT EXISTS (
        SELECT 1 
        FROM information_schema.columns 
        WHERE table_schema = 'public'
        AND table_name = 'deal_pipelines' 
        AND column_name = 'createdBy'
      ) as exists
    `)

    // Get a valid user ID for createdBy (required if column exists)
    let createdById: string | null = null
    
    // Strategy 1: Try to find user by ID (from requireAuth)
    if (user.id) {
      try {
        const dbUserById = await queryOne<{ id: string }>(
          'SELECT id FROM users WHERE id = $1 LIMIT 1',
          [user.id]
        )
        createdById = dbUserById?.id || null
      } catch (error) {
        console.error('Error finding user by ID:', error)
      }
    }
    
    // Strategy 2: Try to find user by email
    if (!createdById && (user as any).email) {
      try {
        const dbUserByEmail = await queryOne<{ id: string }>(
          'SELECT id FROM users WHERE email = $1 LIMIT 1',
          [(user as any).email]
        )
        createdById = dbUserByEmail?.id || null
      } catch (error) {
        console.error('Error finding user by email:', error)
      }
    }
    
    // Strategy 3: Get any admin/manager user
    if (!createdById) {
      try {
        const adminUser = await queryOne<{ id: string }>(
          'SELECT id FROM users WHERE role = $1 OR role = $2 LIMIT 1',
          ['ADMIN', 'MANAGER']
        )
        createdById = adminUser?.id || null
      } catch (error) {
        console.error('Error finding admin/manager user:', error)
      }
    }
    
    // Strategy 4: Get the first user in the system
    if (!createdById) {
      try {
        const firstUser = await queryOne<{ id: string }>(
          'SELECT id FROM users ORDER BY "createdAt" ASC LIMIT 1'
        )
        createdById = firstUser?.id || null
      } catch (error) {
        console.error('Error finding first user:', error)
      }
    }

    // Generate pipeline ID
    const pipelineId = `pipeline_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

    // Create pipeline
    let pipeline
    if (columnExists?.exists) {
      if (!createdById) {
        return NextResponse.json(
          { error: 'Failed to create pipeline: No user found for createdBy field.' },
          { status: 500 }
        )
      }
      
      // Verify the user ID exists before using it
      const verifyUser = await queryOne<{ id: string }>(
        'SELECT id FROM users WHERE id = $1 LIMIT 1',
        [createdById]
      )
      if (!verifyUser) {
        return NextResponse.json(
          { error: 'Failed to create pipeline: User ID does not exist in database.' },
          { status: 500 }
        )
      }
      const pipelineQuery = `
        INSERT INTO deal_pipelines (id, name, description, "isDefault", "createdBy", "createdAt", "updatedAt")
        VALUES ($1, $2, $3, $4, $5, NOW(), NOW())
        RETURNING *
      `;
      pipeline = await queryOne(pipelineQuery, [
        pipelineId,
        name,
        description || null,
        isDefault || false,
        createdById,
      ]);
    } else {
      const pipelineQuery = `
        INSERT INTO deal_pipelines (id, name, description, "isDefault", "createdAt", "updatedAt")
        VALUES ($1, $2, $3, $4, NOW(), NOW())
        RETURNING *
      `;
      pipeline = await queryOne(pipelineQuery, [
        pipelineId,
        name,
        description || null,
        isDefault || false,
      ]);
    }

    // Create stages if provided
    const createdStages = [];
    if (stages && Array.isArray(stages)) {
      for (let i = 0; i < stages.length; i++) {
        const stage = stages[i];
        const stageId = `stage_${Date.now()}_${i}_${Math.random().toString(36).substr(2, 9)}`;
        
        const stageQuery = `
          INSERT INTO deal_pipeline_stages (
            id, "pipelineId", name, description, "order", color, "createdAt", "updatedAt"
          ) VALUES ($1, $2, $3, $4, $5, $6, NOW(), NOW())
          RETURNING *
        `;

        const createdStage = await queryOne(stageQuery, [
          stageId,
          pipelineId,
          stage.name,
          stage.description || null,
          stage.order ?? i,
          stage.color || null,
        ]);

        createdStages.push(createdStage);
      }
    }

    // Return pipeline with stages
    return NextResponse.json({
      ...pipeline,
      stages: createdStages.sort((a, b) => (a.order || 0) - (b.order || 0)),
    }, { status: 201 });
  } catch (error: any) {
    console.error('Error creating pipeline:', error);
    return NextResponse.json(
      { error: 'Failed to create pipeline', details: error.message },
      { status: 500 }
    );
  }
}
