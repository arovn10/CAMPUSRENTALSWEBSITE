import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/auth'
import { canAccessProperty } from '@/lib/access'
import { prisma } from '@/lib/prisma'
import { investorS3Service } from '@/lib/investorS3Service'

// Prisma talks to Accelerate over fetch; keep Next's data cache out of it so
// route handlers never serve stale DB reads.
export const fetchCache = 'force-no-store'
export const dynamic = 'force-dynamic'

// Increase max duration for file uploads
export const maxDuration = 60

export async function GET(request: NextRequest) {
  try {
    const user = await requireAuth(request)
    if (!user) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
    }
    const { searchParams } = new URL(request.url)
    const propertyId = searchParams.get('propertyId')
    
    if (!propertyId) {
      return NextResponse.json(
        { error: 'Property ID is required' },
        { status: 400 }
      )
    }

    if (!user) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
    }
    if (!(await canAccessProperty(user, propertyId))) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    // Get insurance records for the property
    const insuranceRecords = await prisma.insurance.findMany({
      where: { propertyId },
      orderBy: { createdAt: 'desc' }
    })
    
    return NextResponse.json(insuranceRecords)
  } catch (error) {
    console.error('Error fetching insurance records:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}

export async function POST(request: NextRequest) {
  try {
    const user = await requireAuth(request)
    if (!user) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
    }
    
    // Check if user has permission to create insurance records
    if (user.role !== 'ADMIN' && user.role !== 'MANAGER') {
      return NextResponse.json(
        { error: 'Insufficient permissions' },
        { status: 403 }
      )
    }
    
    // Handle FormData for file uploads
    const formData = await request.formData()
    const propertyId = formData.get('propertyId') as string
    const provider = formData.get('provider') as string
    const policyNumber = formData.get('policyNumber') as string
    const annualPremium = formData.get('annualPremium') as string
    const coverageAmount = formData.get('coverageAmount') as string
    const renewalDate = formData.get('renewalDate') as string
    const notes = formData.get('notes') as string
    const documentFile = formData.get('document') as File | null
    
    let documentUrl: string | null = null
    let documentFileName: string | null = null
    let documentS3Key: string | null = null
    
    // Upload document to S3 if provided
    if (documentFile && documentFile.size > 0) {
      try {
        const buffer = Buffer.from(await documentFile.arrayBuffer())
        const uploadResult = await investorS3Service.uploadFile({
          fileName: documentFile.name,
          buffer,
          contentType: documentFile.type || 'application/pdf',
          propertyId
        })
        
        documentUrl = uploadResult.url
        documentFileName = uploadResult.fileName
        documentS3Key = uploadResult.key
      } catch (uploadError) {
        console.error('Error uploading insurance document to S3:', uploadError)
        return NextResponse.json(
          { error: 'Failed to upload document', details: uploadError instanceof Error ? uploadError.message : 'Unknown error' },
          { status: 500 }
        )
      }
    }
    
    // Create insurance record
    const insuranceRecord = await prisma.insurance.create({
      data: {
        propertyId,
        provider,
        policyNumber,
        annualPremium: parseFloat(annualPremium),
        coverageAmount: parseFloat(coverageAmount),
        renewalDate: new Date(renewalDate),
        notes: notes || '',
        createdBy: user.id,
        documentUrl,
        documentFileName,
        documentS3Key
      }
    })
    
    return NextResponse.json(insuranceRecord, { status: 201 })
  } catch (error) {
    console.error('Error creating insurance record:', error)
    return NextResponse.json(
      { error: 'Internal server error', details: process.env.NODE_ENV === 'development' ? (error instanceof Error ? error.message : 'Unknown error') : undefined },
      { status: 500 }
    )
  }
} 